"""Direct-mode tests for v2: deals paid in USDC through ReadEscrow on Base Sepolia, and feed-only deals."""

import hashlib
import json
import re

from tests.direct.conftest import CONTRACT_PATH, to_hex
from tests.direct.test_read_proof import (APPLE_ID, FEED, GEN, GUID, NOW, POINTS, _at, _balance, _deposit, _feed,
                                          _item, _owed, _setup, _web)

ESCROW = "0x" + "e5" * 20
RPC = "https://sepolia.base.org"
DEAL = "0x" + "ab" * 32
USDC = 2_000_000  # 2 USDC per read
STAKE = 5 * 10**16
REFUND = "2026-12-31T00:00:00"  # the window ends 11-30: 14 days + 1 survival day + 7 days = 12-22 at the earliest
SHOW = "0x" + "5a" * 20
BRAND = "Gamut Podcast Network"


def _secs(iso):
    from datetime import datetime, timezone
    return int(datetime.fromisoformat(iso).replace(tzinfo=timezone.utc).timestamp())


def terms_hash(feed=FEED, apple_id=APPLE_ID, brand=BRAND, code="", points=POINTS, start="2026-11-01", end="2026-11-30",
               survival=1):
    pts = [p.strip() for p in re.split(r"[|\n]", points) if p.strip()]
    raw = json.dumps([feed, apple_id, brand, code, pts, start, end, survival], separators=(",", ":"), ensure_ascii=False)
    return "0x" + hashlib.sha256(raw.encode()).hexdigest()


def _word(v):
    if isinstance(v, str):
        return v[2:].rjust(64, "0")
    return format(v, "064x")


def _record(vm, c_addr, sponsor, **over):
    r = dict(sponsor=sponsor, relayer="0x" + "7e" * 20, court=c_addr, terms=terms_hash(), price=USDC, slots=2, orders=0,
             refund_after=_secs(REFUND), balance=2 * USDC)
    r.update(over)
    result = "0x" + "".join(_word(r[k]) for k in ("sponsor", "relayer", "court", "terms", "price", "slots", "orders",
                                                     "refund_after", "balance"))
    return {"jsonrpc": "2.0", "id": 1, "result": result}


def _base(vm, body, status=200):
    payload = json.dumps(body).encode()
    vm.mock_web("^" + re.escape(RPC) + "$", {"method": "POST", "response": {"status": status, "headers": {}, "body": payload}})


def _contract(vm, deploy, sponsor, escrow=ESCROW):
    _at(vm, NOW)
    vm.sender = sponsor
    return deploy(CONTRACT_PATH, escrow)


def _open_escrow(vm, c, sponsor, expect=None, record=None, setup=None, **terms):
    _setup(vm, **(setup or {}))
    addr = to_hex(vm._contract_address).lower()
    _base(vm, record if record is not None else _record(vm, addr, to_hex(sponsor).lower()))
    args = dict(feed=FEED, apple_id=APPLE_ID, brand=BRAND, code="", points=POINTS, start="2026-11-01", end="2026-11-30",
                survival_days=1, escrow_deal=DEAL)
    args.update(terms)
    vm.sender = sponsor
    if expect:
        with vm.expect_revert(expect):
            c.open_escrow_deal(*args.values())
        return None
    return c.open_escrow_deal(*args.values())


def _usdc_deal(vm, deploy, sponsor):
    c = _contract(vm, deploy, sponsor)
    return c, _open_escrow(vm, c, sponsor)


def _deliver(vm, c, deal, who, **setup):
    _setup(vm, **setup)
    vm.sender = who
    return c.deliver(deal, GUID)


def _gen_books_empty(c):
    t = _balance(c)
    assert (t["budgets"], t["reserved"]) == ("0", "0")
    return t


# --- opening ---------------------------------------------------------------------------------------------------------


def test_escrow_deal_takes_price_and_slots_from_base(direct_vm, direct_deploy, direct_alice):
    c, deal_id = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    d = c.get_deal(deal_id)
    assert (d.escrow, int(d.price), int(d.slots), int(d.budget), d.refund_after) == (DEAL, USDC, 2, 2 * USDC, REFUND)
    _gen_books_empty(c)  # no GEN changed hands: the budget is on Base


def test_escrow_must_name_this_sponsor(direct_vm, direct_deploy, direct_alice, direct_bob):
    c = _contract(direct_vm, direct_deploy, direct_alice)
    addr = to_hex(direct_vm._contract_address).lower()
    _open_escrow(direct_vm, c, direct_bob, expect="opened by another sponsor",
                 record=_record(direct_vm, addr, to_hex(direct_alice).lower()))


def test_escrow_must_name_this_contract(direct_vm, direct_deploy, direct_alice):
    c = _contract(direct_vm, direct_deploy, direct_alice)
    _open_escrow(direct_vm, c, direct_alice, expect="names another court",
                 record=_record(direct_vm, "0x" + "c0" * 20, to_hex(direct_alice).lower()))


def test_escrow_must_commit_to_these_exact_terms(direct_vm, direct_deploy, direct_alice):
    c = _contract(direct_vm, direct_deploy, direct_alice)
    _open_escrow(direct_vm, c, direct_alice, expect="funded for other terms", code="SHOW20")  # Base committed to no code


def test_escrow_must_be_fully_funded_and_unpaid(direct_vm, direct_deploy, direct_alice):
    c = _contract(direct_vm, direct_deploy, direct_alice)
    addr, me = to_hex(direct_vm._contract_address).lower(), to_hex(direct_alice).lower()
    _open_escrow(direct_vm, c, direct_alice, expect="not fully funded", record=_record(direct_vm, addr, me, orders=1, balance=USDC))


def test_escrow_must_outlast_every_confirmation(direct_vm, direct_deploy, direct_alice):
    c = _contract(direct_vm, direct_deploy, direct_alice)
    addr, me = to_hex(direct_vm._contract_address).lower(), to_hex(direct_alice).lower()
    _open_escrow(direct_vm, c, direct_alice, expect="returns to the sponsor before 2026-12-22",
                 record=_record(direct_vm, addr, me, refund_after=_secs("2026-12-21T00:00:00")))


def test_unknown_escrow_deal_and_unreadable_base_are_refused(direct_vm, direct_deploy, direct_alice):
    c = _contract(direct_vm, direct_deploy, direct_alice)
    addr = to_hex(direct_vm._contract_address).lower()
    _open_escrow(direct_vm, c, direct_alice, expect="no deal with this id", record=_record(direct_vm, addr, "0x" + "0" * 40))
    _open_escrow(direct_vm, c, direct_alice, expect="could not be read", record={"jsonrpc": "2.0", "id": 1, "error": {"code": -1}})


def test_one_deal_per_escrow(direct_vm, direct_deploy, direct_alice):
    c, _ = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    _open_escrow(direct_vm, c, direct_alice, expect="already funds a deal")


def test_contract_without_escrow_refuses_usdc_deals(direct_vm, direct_deploy, direct_alice):
    c = _contract(direct_vm, direct_deploy, direct_alice, escrow="")
    _open_escrow(direct_vm, c, direct_alice, expect="deployed without ReadEscrow")


def test_bad_escrow_id_is_refused_before_any_reading(direct_vm, direct_deploy, direct_alice):
    c = _contract(direct_vm, direct_deploy, direct_alice)
    _open_escrow(direct_vm, c, direct_alice, expect="ReadEscrow deal id", escrow_deal="deal_0")


# --- paying ----------------------------------------------------------------------------------------------------------


def test_confirmed_read_becomes_one_usdc_order_to_the_feeds_wallet(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, deal_id = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    read_id = _deliver(direct_vm, c, deal_id, direct_bob)
    assert c.get_read(read_id).state == "held"
    assert int(c.get_deal(deal_id).reserved) == USDC
    _gen_books_empty(c)
    _setup(direct_vm, feed=_feed(wallet=SHOW))
    assert c.confirm(read_id) == "paid"
    orders = c.get_orders(0, 10)
    assert len(orders) == 1
    o = orders[0]
    assert (o.id, o.deal_id, o.read_id, o.escrow, o.to, int(o.amount), o.kind) == ("order_0", deal_id, read_id, DEAL, SHOW, USDC, "price")
    d = c.get_deal(deal_id)
    assert (int(d.reserved), int(d.paid_total), int(d.budget)) == (0, USDC, USDC)
    assert _owed(c, direct_alice) == 0
    _gen_books_empty(c)


def test_no_wallet_yet_then_claim_orders_the_price(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, deal_id = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    read_id = _deliver(direct_vm, c, deal_id, direct_bob)
    _setup(direct_vm)
    assert c.confirm(read_id) == "awaiting_wallet"
    assert c.get_orders(0, 10) == []
    assert _balance(c)["held"] == "0"  # the held price is USDC, on Base
    _setup(direct_vm, feed=_feed(wallet=SHOW))
    assert c.claim(read_id).lower() == SHOW
    assert [(o.to, int(o.amount)) for o in c.get_orders(0, 10)] == [(SHOW, USDC)]


def test_dismissed_dispute_stakes_gen_and_pays_it_beside_the_usdc_price(direct_vm, direct_deploy, direct_alice, direct_bob,
                                                                       direct_charlie):
    c, deal_id = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    read_id = _deliver(direct_vm, c, deal_id, direct_bob)
    _deposit(direct_vm, c, direct_charlie, STAKE)
    _setup(direct_vm)
    direct_vm.sender = direct_charlie
    assert c.dispute(read_id) == "DISMISSED"
    assert _balance(c)["reserved"] == str(STAKE)  # the GEN stake waits with the read
    _setup(direct_vm, feed=_feed(wallet=SHOW))
    assert c.confirm(read_id) == "paid"
    assert [(o.to, int(o.amount)) for o in c.get_orders(0, 10)] == [(SHOW, USDC)]
    assert int(c.owed_to(SHOW)) == STAKE
    t = _balance(c)
    assert (t["reserved"], t["owed"]) == ("0", str(STAKE))


def test_dismissed_stake_waits_with_the_price_for_a_wallet(direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie):
    c, deal_id = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    read_id = _deliver(direct_vm, c, deal_id, direct_bob)
    _deposit(direct_vm, c, direct_charlie, STAKE)
    _setup(direct_vm)
    direct_vm.sender = direct_charlie
    c.dispute(read_id)
    _setup(direct_vm)
    assert c.confirm(read_id) == "awaiting_wallet"
    assert _balance(c)["held"] == str(STAKE)
    _setup(direct_vm, feed=_feed(wallet=SHOW))
    c.claim(read_id)
    assert int(c.owed_to(SHOW)) == STAKE
    assert _balance(c)["held"] == "0"


def test_upheld_dispute_orders_the_usdc_bounty_and_returns_the_rest(direct_vm, direct_deploy, direct_alice, direct_bob,
                                                                    direct_charlie):
    c, deal_id = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    read_id = _deliver(direct_vm, c, deal_id, direct_bob)
    _deposit(direct_vm, c, direct_charlie, STAKE)
    _setup(direct_vm, points=(True, False))  # read again: a talking point is gone
    direct_vm.sender = direct_charlie
    assert c.dispute(read_id) == "UPHELD"
    me = to_hex(direct_charlie).lower()
    assert [(o.to, int(o.amount), o.kind) for o in c.get_orders(0, 10)] == [(me, USDC // 10, "bounty")]
    assert _owed(c, direct_charlie) == STAKE  # the GEN stake comes back
    d = c.get_deal(deal_id)
    assert (int(d.reserved), int(d.budget)) == (0, 2 * USDC - USDC // 10)
    _gen_books_empty(c)


def test_confirm_too_close_to_the_refund_orders_nothing(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, deal_id = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    read_id = _deliver(direct_vm, c, deal_id, direct_bob)
    _at(direct_vm, "2026-12-29T00:00:00Z")  # two days before the escrow returns
    _setup(direct_vm, feed=_feed(wallet=SHOW))
    assert c.confirm(read_id) == "returned"
    assert c.get_orders(0, 10) == []
    assert json.loads(c.get_read(read_id).confirm_json)["code"] == "escrow_returning"


def test_late_claim_is_refused_and_reclaim_returns_the_gen_stake(direct_vm, direct_deploy, direct_alice, direct_bob,
                                                                 direct_charlie):
    c, deal_id = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    read_id = _deliver(direct_vm, c, deal_id, direct_bob)
    _deposit(direct_vm, c, direct_charlie, STAKE)
    _setup(direct_vm)
    direct_vm.sender = direct_charlie
    c.dispute(read_id)
    _setup(direct_vm)
    c.confirm(read_id)
    with direct_vm.expect_revert("held until 2026-12-31"):
        c.reclaim(read_id)
    _at(direct_vm, "2026-12-30T00:00:00Z")
    _setup(direct_vm, feed=_feed(wallet=SHOW))
    with direct_vm.expect_revert("escrow is returning"):
        c.claim(read_id)
    c.reclaim(read_id)
    assert _owed(c, direct_alice) == STAKE
    assert c.get_read(read_id).state == "returned"
    t = _balance(c)
    assert (t["held"], t["owed"]) == ("0", str(STAKE))


def test_close_of_a_usdc_deal_moves_no_gen(direct_vm, direct_deploy, direct_alice):
    c, deal_id = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    _at(direct_vm, "2026-12-20T00:00:00Z")
    assert c.close_deal(deal_id) == str(2 * USDC)
    assert _owed(c, direct_alice) == 0
    assert int(c.get_deal(deal_id).returned_total) == 2 * USDC
    _gen_books_empty(c)


def test_gen_deals_still_pay_in_gen_next_to_usdc_deals(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, usdc_deal = _usdc_deal(direct_vm, direct_deploy, direct_alice)
    _deposit(direct_vm, c, direct_alice, GEN)
    _setup(direct_vm)
    direct_vm.sender = direct_alice
    gen_deal = c.open_deal(FEED, APPLE_ID, BRAND, "", POINTS, "2026-11-01", "2026-11-30", 1, GEN, 1)
    read_id = _deliver(direct_vm, c, gen_deal, direct_bob)
    _setup(direct_vm, feed=_feed(wallet=SHOW))
    assert c.confirm(read_id) == "paid"
    assert int(c.owed_to(SHOW)) == GEN
    assert c.get_orders(0, 10) == []
    assert c.get_deal(usdc_deal).escrow == DEAL


# --- feed-only deals ---------------------------------------------------------------------------------------------------


def test_feed_only_deal_reads_no_apple(direct_vm, direct_deploy, direct_alice, direct_bob):
    c = _contract(direct_vm, direct_deploy, direct_alice)
    _deposit(direct_vm, c, direct_alice, GEN)
    direct_vm.clear_mocks()
    _web(direct_vm, FEED, _feed(items=[_item()], wallet=SHOW))
    direct_vm.sender = direct_alice
    deal_id = c.open_deal(FEED, "", BRAND, "", POINTS, "2026-11-01", "2026-11-30", 1, GEN, 1)
    _setup(direct_vm, feed=_feed(wallet=SHOW), apple_status=500)  # Apple would fail: it is never asked
    read_id = _deliver(direct_vm, c, deal_id, direct_bob, feed=_feed(wallet=SHOW), apple_status=500)
    r = c.get_read(read_id)
    assert (r.verdict, r.state) == ("DELIVERED", "held")
    assert json.loads(r.reading_json)["facts"]["apple"] == {}
