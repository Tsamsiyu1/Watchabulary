import type { Stage } from "./api/client";

/** Namen der Lernstufen an einzelnen Wörtern */
export const stageLabels: Record<Stage, string> = {
  new: "new",
  planned: "in progress",
  learning: "currently learning",
  learned: "learned",
  ignored: "ignored",
};
