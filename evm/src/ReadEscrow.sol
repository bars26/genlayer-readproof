// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title ReadEscrow
/// @notice Holds a podcast sponsor's USDC on Base for a ReadProof deal and pays it out only as ReadProof, a GenLayer
/// Intelligent Contract, rules.
///
/// - The sponsor opens a deal here first: the price per read, the number of reads, the GenLayer contract that will
///   judge them (`court`), the hash of the plain terms (show, sponsor name, promo code, talking points, window,
///   survival), the relayer, and the time the escrow returns to the sponsor. The whole budget is funded at opening.
/// - ReadProof's validators read this record from Base before they accept the deal on GenLayer: same sponsor, same
///   court, same terms, fully funded, nothing paid yet.
/// - When ReadProof confirms a read (or upholds a dispute), it records a payment order. The relayer brings each order
///   here, once: at most one read's price per order, never more than the deal holds.
/// - From `refundAfter` on, anyone can send whatever is left back to the sponsor. Nothing can stay here forever.
///
/// Trust: the relayer is the Internet Court connector pattern B (a trusted watcher) chosen by the sponsor per deal.
/// It cannot take the money for itself beyond what an order allows, and every settlement names its GenLayer order, so
/// anyone can compare the two chains (the ReadProof site does).
contract ReadEscrow {
    IERC20 public immutable usdc;

    uint256 public constant MAX_SLOTS = 10;

    struct Deal {
        address sponsor;
        address relayer;
        address court; // the ReadProof contract on GenLayer that judges this deal
        bytes32 terms; // sha256 of the deal's terms, as ReadProof writes them
        uint128 price; // per read, in USDC's smallest unit
        uint32 slots;
        uint32 orders; // payment orders settled
        uint64 refundAfter; // from this time on, what is left goes back to the sponsor
        uint128 balance; // USDC still held for the deal
    }

    mapping(bytes32 => Deal) public deals;
    mapping(bytes32 => mapping(bytes32 => bool)) public settled; // deal id => keccak256(order id) => paid

    event DealOpened(
        bytes32 indexed id,
        address indexed sponsor,
        address indexed court,
        address relayer,
        bytes32 terms,
        uint256 price,
        uint256 slots,
        uint64 refundAfter
    );
    event Settled(bytes32 indexed id, bytes32 indexed orderKey, address indexed to, uint256 amount, string order);
    event Refunded(bytes32 indexed id, address indexed sponsor, uint256 amount);

    constructor(IERC20 usdc_) {
        usdc = usdc_;
    }

    /// @notice Open and fully fund a deal. The id is keccak256(sponsor, salt), so nobody can take it first.
    function openDeal(
        bytes32 salt,
        address court,
        address relayer,
        bytes32 terms,
        uint128 price,
        uint32 slots,
        uint64 refundAfter
    ) external returns (bytes32 id) {
        id = keccak256(abi.encode(msg.sender, salt));
        require(deals[id].sponsor == address(0), "ReadEscrow:deal-exists");
        require(court != address(0) && relayer != address(0), "ReadEscrow:zero-address");
        require(terms != bytes32(0), "ReadEscrow:no-terms");
        require(price > 0 && slots >= 1 && slots <= MAX_SLOTS, "ReadEscrow:bad-size");
        require(refundAfter > block.timestamp + 1 hours && refundAfter < block.timestamp + 400 days, "ReadEscrow:bad-refund-time");
        uint128 budget = price * slots;
        deals[id] = Deal(msg.sender, relayer, court, terms, price, slots, 0, refundAfter, budget);
        require(usdc.transferFrom(msg.sender, address(this), budget), "ReadEscrow:transfer-failed");
        emit DealOpened(id, msg.sender, court, relayer, terms, price, slots, refundAfter);
    }

    /// @notice The relayer brings one of ReadProof's payment orders: `order` is its id on GenLayer (e.g. "order_3").
    function settle(bytes32 id, string calldata order, address to, uint256 amount) external {
        Deal storage d = deals[id];
        require(d.sponsor != address(0), "ReadEscrow:no-deal");
        require(msg.sender == d.relayer, "ReadEscrow:not-relayer");
        require(block.timestamp < d.refundAfter, "ReadEscrow:refund-time");
        bytes32 key = keccak256(bytes(order));
        require(!settled[id][key], "ReadEscrow:already-settled");
        require(to != address(0) && amount > 0 && amount <= d.price, "ReadEscrow:bad-order");
        require(amount <= d.balance, "ReadEscrow:insufficient");
        settled[id][key] = true;
        d.balance -= uint128(amount);
        d.orders += 1;
        require(usdc.transfer(to, amount), "ReadEscrow:transfer-failed");
        emit Settled(id, key, to, amount, order);
    }

    /// @notice From `refundAfter` on, anyone sends what is left of a deal back to its sponsor.
    function refund(bytes32 id) external returns (uint256 amount) {
        Deal storage d = deals[id];
        require(d.sponsor != address(0), "ReadEscrow:no-deal");
        require(block.timestamp >= d.refundAfter, "ReadEscrow:too-early");
        amount = d.balance;
        require(amount > 0, "ReadEscrow:empty");
        d.balance = 0;
        require(usdc.transfer(d.sponsor, amount), "ReadEscrow:transfer-failed");
        emit Refunded(id, d.sponsor, amount);
    }

    function dealId(address sponsor, bytes32 salt) external pure returns (bytes32) {
        return keccak256(abi.encode(sponsor, salt));
    }
}
