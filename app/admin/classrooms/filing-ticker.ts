"use client";

// 2026-12-03 (the first real lessons): the site has no scheduled tick, so a recording moves to Google
// Drive only while an owner's page asks for ticks. Room2's 2-hour recording (180 MB) sat half-way for
// hours: the overview asked only while it was in front (a Vercel sign-in window covered it), and each
// tick moves about 8 MB. Now the overview and the fixed rooms' page both tick whether or not they are
// in front (a browser slows a hidden page's timer to about once a minute), a tick that had to stop
// part-way through a recording is followed by another at once, and closing the page while a recording
// is still on its way asks first.

import { useCallback, useEffect, useRef, useState } from "react";

import { adminFetch } from "../admin-api";

export type TickAnswer = { continued?: number; filingOpen?: number | null };

export const TICK_EVERY_MS = 15_000;
// At most this many ticks back to back (about 8 MB each); the next regular tick carries on after that.
export const DRAIN_MAX_TICKS = 60;

// Ticks again at once while the last tick stopped part-way through a recording (`continued`). Only that
// tick's own work counts: one that found the recording already being moved (by another open page) has
// nothing to continue, so two pages never race each other here.
export async function drainFiling(first: TickAnswer, tick: () => Promise<TickAnswer>, { stopped = () => false, max = DRAIN_MAX_TICKS }: { stopped?: () => boolean; max?: number } = {}) {
  let last = first;
  let ticks = 0;
  while ((last.continued ?? 0) > 0 && ticks < max && !stopped()) {
    last = await tick();
    ticks += 1;
  }
  return { last, ticks };
}

const askTick = () => adminFetch<TickAnswer>("/api/admin/classrooms/tick", { method: "POST", body: "{}" });

// `every`: tick on this interval (the fixed rooms' page); null when the page calls `tick` itself (the
// overview, which also reads its lessons after each tick). `tick` resolves after the first tick; any
// ticks back to back run after it without holding the page up.
export function useFilingTicker({ every }: { every: number | null }) {
  const [filingOpen, setFilingOpen] = useState(0);
  const [tickFailed, setTickFailed] = useState(false);
  const busy = useRef(false);
  const alive = useRef(true);

  const note = useCallback((answer: TickAnswer) => {
    setTickFailed(false);
    if (typeof answer.filingOpen === "number") setFilingOpen(answer.filingOpen);
    return answer;
  }, []);

  const tick = useCallback(async () => {
    if (busy.current) return; // ticks back to back are running: they do this one's work
    busy.current = true;
    let first: TickAnswer;
    try {
      first = note(await askTick());
    } catch {
      setTickFailed(true);
      busy.current = false;
      return;
    }
    void drainFiling(first, async () => note(await askTick()), { stopped: () => !alive.current })
      .catch(() => setTickFailed(true))
      .finally(() => { busy.current = false; });
  }, [note]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (every == null) return;
    void tick();
    const timer = setInterval(() => void tick(), every);
    return () => clearInterval(timer);
  }, [every, tick]);

  // Closing or leaving the page while a recording is still on its way to Drive asks first.
  useEffect(() => {
    if (filingOpen <= 0) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [filingOpen]);

  return { tick, filingOpen, tickFailed };
}
