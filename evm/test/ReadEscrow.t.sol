// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

import {Test} from "forge-std/Test.sol";
import {ReadEscrow, IERC20} from "../src/ReadEscrow.sol";

contract MockUSDC is IERC20 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount && allowance[from][msg.sender] >= amount, "allowance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract ReadEscrowTest is Test {
    MockUSDC usdc;
    ReadEscrow escrow;
    address sponsor = address(0x5905);
    address relayer = address(0x7E1A);
    address court = address(0xC0DE);
    address show = address(0x5404);
    address disputer = address(0xD15);
    bytes32 terms = sha256("feed\napple\nbrand");
    uint128 constant PRICE = 2_000_000; // 2 USDC

    function setUp() public {
        usdc = new MockUSDC();
        escrow = new ReadEscrow(usdc);
        usdc.mint(sponsor, 100_000_000);
        vm.prank(sponsor);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function _open(uint32 slots) internal returns (bytes32 id) {
        vm.prank(sponsor);
        id = escrow.openDeal(bytes32("salt"), court, relayer, terms, PRICE, slots, uint64(block.timestamp + 10 days));
    }

    function test_open_funds_the_whole_budget() public {
        bytes32 id = _open(3);
        assertEq(id, escrow.dealId(sponsor, bytes32("salt")));
        assertEq(usdc.balanceOf(address(escrow)), 3 * PRICE);
        (address s, address r, address c, bytes32 t, uint128 p, uint32 n, uint32 o, , uint128 bal) = escrow.deals(id);
        assertEq(s, sponsor);
        assertEq(r, relayer);
        assertEq(c, court);
        assertEq(t, terms);
        assertEq(p, PRICE);
        assertEq(n, 3);
        assertEq(o, 0);
        assertEq(bal, 3 * PRICE);
    }

    function test_same_salt_cannot_be_opened_twice() public {
        _open(1);
        vm.prank(sponsor);
        vm.expectRevert("ReadEscrow:deal-exists");
        escrow.openDeal(bytes32("salt"), court, relayer, terms, PRICE, 1, uint64(block.timestamp + 10 days));
    }

    function test_another_sponsor_with_the_same_salt_gets_another_id() public {
        bytes32 a = _open(1);
        address other = address(0xBEEF);
        usdc.mint(other, PRICE);
        vm.startPrank(other);
        usdc.approve(address(escrow), PRICE);
        bytes32 b = escrow.openDeal(bytes32("salt"), court, relayer, terms, PRICE, 1, uint64(block.timestamp + 10 days));
        vm.stopPrank();
        assertTrue(a != b);
    }

    function test_open_checks_its_inputs() public {
        vm.startPrank(sponsor);
        vm.expectRevert("ReadEscrow:bad-size");
        escrow.openDeal(bytes32("a"), court, relayer, terms, PRICE, 0, uint64(block.timestamp + 10 days));
        vm.expectRevert("ReadEscrow:bad-size");
        escrow.openDeal(bytes32("a"), court, relayer, terms, PRICE, 11, uint64(block.timestamp + 10 days));
        vm.expectRevert("ReadEscrow:bad-size");
        escrow.openDeal(bytes32("a"), court, relayer, terms, 0, 1, uint64(block.timestamp + 10 days));
        vm.expectRevert("ReadEscrow:no-terms");
        escrow.openDeal(bytes32("a"), court, relayer, bytes32(0), PRICE, 1, uint64(block.timestamp + 10 days));
        vm.expectRevert("ReadEscrow:zero-address");
        escrow.openDeal(bytes32("a"), address(0), relayer, terms, PRICE, 1, uint64(block.timestamp + 10 days));
        vm.expectRevert("ReadEscrow:bad-refund-time");
        escrow.openDeal(bytes32("a"), court, relayer, terms, PRICE, 1, uint64(block.timestamp + 10 minutes));
        vm.stopPrank();
    }

    function test_relayer_settles_an_order_once() public {
        bytes32 id = _open(2);
        vm.prank(relayer);
        escrow.settle(id, "order_0", show, PRICE);
        assertEq(usdc.balanceOf(show), PRICE);
        assertTrue(escrow.settled(id, keccak256("order_0")));
        vm.prank(relayer);
        vm.expectRevert("ReadEscrow:already-settled");
        escrow.settle(id, "order_0", show, PRICE);
    }

    function test_only_the_deals_relayer_settles() public {
        bytes32 id = _open(1);
        vm.prank(sponsor);
        vm.expectRevert("ReadEscrow:not-relayer");
        escrow.settle(id, "order_0", sponsor, PRICE);
        vm.prank(show);
        vm.expectRevert("ReadEscrow:not-relayer");
        escrow.settle(id, "order_0", show, PRICE);
    }

    function test_an_order_pays_at_most_one_price() public {
        bytes32 id = _open(3);
        vm.prank(relayer);
        vm.expectRevert("ReadEscrow:bad-order");
        escrow.settle(id, "order_0", show, PRICE + 1);
    }

    function test_orders_never_pay_more_than_the_deal_holds() public {
        bytes32 id = _open(1);
        vm.startPrank(relayer);
        escrow.settle(id, "order_0", disputer, PRICE / 10); // an upheld dispute's 10% bounty
        vm.expectRevert("ReadEscrow:insufficient");
        escrow.settle(id, "order_1", show, PRICE);
        escrow.settle(id, "order_1", show, PRICE - PRICE / 10);
        vm.stopPrank();
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_refund_only_from_refund_after_and_to_the_sponsor() public {
        bytes32 id = _open(3);
        vm.prank(relayer);
        escrow.settle(id, "order_0", show, PRICE);
        vm.expectRevert("ReadEscrow:too-early");
        escrow.refund(id);
        vm.warp(block.timestamp + 10 days);
        uint256 before = usdc.balanceOf(sponsor);
        vm.prank(show); // anyone can trigger it; the money still goes to the sponsor
        assertEq(escrow.refund(id), 2 * PRICE);
        assertEq(usdc.balanceOf(sponsor), before + 2 * PRICE);
        vm.expectRevert("ReadEscrow:empty");
        escrow.refund(id);
    }

    function test_no_settlement_once_the_refund_time_has_come() public {
        bytes32 id = _open(1);
        vm.warp(block.timestamp + 10 days);
        vm.prank(relayer);
        vm.expectRevert("ReadEscrow:refund-time");
        escrow.settle(id, "order_0", show, PRICE);
    }

    function test_deals_do_not_share_money() public {
        bytes32 a = _open(1);
        vm.prank(sponsor);
        bytes32 b = escrow.openDeal(bytes32("other"), court, relayer, terms, PRICE, 1, uint64(block.timestamp + 10 days));
        vm.startPrank(relayer);
        escrow.settle(a, "order_0", show, PRICE);
        vm.expectRevert("ReadEscrow:insufficient");
        escrow.settle(a, "order_1", show, 1);
        escrow.settle(b, "order_0", show, PRICE); // same order id, other deal: its own record
        vm.stopPrank();
    }

    function testFuzz_books_balance(uint8 n, uint64 seed) public {
        uint32 slots = uint32(bound(n, 1, 10));
        bytes32 id = _open(slots);
        uint256 paid;
        vm.startPrank(relayer);
        for (uint256 i = 0; i < slots; i++) {
            uint256 amount = bound(uint256(keccak256(abi.encode(seed, i))), 1, PRICE);
            escrow.settle(id, string(abi.encodePacked("order_", vm.toString(i))), show, amount);
            paid += amount;
        }
        vm.stopPrank();
        (, , , , , , , , uint128 bal) = escrow.deals(id);
        assertEq(uint256(bal) + paid, uint256(slots) * PRICE);
        assertEq(usdc.balanceOf(address(escrow)), bal);
    }
}
