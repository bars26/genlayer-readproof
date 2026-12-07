"use client";

import { useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { useOrders } from "@/lib/hooks/useReadProof";
import { BASESCAN, escrowUrl, formatUsdc } from "@/lib/escrow";
import { currentNetwork } from "@/lib/network";
import { Button } from "./ui/button";

const short = (a: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

/** USDC payments ReadProof decided, and whether the relayer has carried each to ReadEscrow on Base Sepolia. */
export function OrdersPanel() {
  const { data, isFetching, refetch } = useOrders();
  const [relaying, setRelaying] = useState(false);
  const waiting = (data ?? []).filter((o) => o.settled === false).length;
  const relay = async () => {
    setRelaying(true);
    try {
      await fetch(`/api/relay?network=${currentNetwork().id}`, { method: "POST" });
      await refetch();
    } finally {
      setRelaying(false);
    }
  };
  return (
    <div className="brand-card p-5 space-y-3 text-sm">
      <h3 className="display text-xl">USDC payments on Base</h3>
      <p className="text-xs text-muted-foreground">
        On a USDC deal, every payment GenLayer decides (a confirmed read to the show&apos;s wallet, an upheld dispute&apos;s 10% to the
        disputer) is an order. A relayer carries it to{" "}
        <a className="underline" href={escrowUrl()} target="_blank" rel="noopener noreferrer">
          ReadEscrow
        </a>
        , which pays each order once, up to the price, only to the order&apos;s recipient and only before the refund date.
      </p>
      {!data || data.length === 0 ? (
        <p className="text-xs text-muted-foreground">{isFetching ? "Reading orders…" : "No order yet."}</p>
      ) : (
        <ul className="space-y-1.5 text-xs">
          {data.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-muted/60 p-2">
              <span className="mono text-muted-foreground">{o.id}</span>
              <span className="font-medium">{formatUsdc(o.amount)} USDC</span>
              <span>
                {o.kind === "price" ? "to the show" : "to the disputer"}{" "}
                <a className="mono hover:underline" href={`${BASESCAN}/address/${o.to}#tokentxns`} target="_blank" rel="noopener noreferrer">
                  {short(o.to)} <ExternalLink className="inline w-3 h-3" />
                </a>
              </span>
              <span className="text-muted-foreground">
                {o.read_id} · {o.deal_id}
              </span>
              <span className={`ml-auto font-medium ${o.settled ? "text-[#2F7A55]" : "text-[#A7342A]"}`}>
                {o.settled === null ? "?" : o.settled ? "paid on Base" : "waiting for the relayer"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {waiting > 0 && (
        <Button size="sm" variant="outline" onClick={relay} disabled={relaying}>
          {relaying && <Loader2 className="w-4 h-4 animate-spin" />} Ask the relayer to carry {waiting} order{waiting === 1 ? "" : "s"}
        </Button>
      )}
    </div>
  );
}
