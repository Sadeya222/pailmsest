"use client";

import { useSyncExternalStore } from "react";
import { getServerSnapshot, getSnapshot, subscribe } from "./tracker";

/** Live view of the collector state (consent, queue, sync, API health). */
export function useCollector() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
