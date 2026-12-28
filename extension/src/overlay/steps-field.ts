// The recorded steps in the "New note" box: the list that leaves with the note, where each line can be
// removed. The names come from the page: placed with textContent only.

import { t } from "../../../src/core/i18n.ts";
import { describeSteps, type Step } from "../../../src/core/steps.ts";
import { removableRow } from "./events-field.ts";

export class StepsField {
  readonly element = document.createElement("div");
  #steps: Step[];

  /** onRemove: the button that had the focus has just left. */
  constructor(steps: Step[], onRemove: (steps: Step[]) => void) {
    this.#steps = steps;
    this.element.className = "events steps";
    const details = document.createElement("details");
    details.open = true;
    const count = document.createElement("summary");
    const list = document.createElement("ol");
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = t("overlay.stepsHint");
    details.append(count, list);
    const update = () => {
      count.textContent = t("overlay.steps", { count: this.#steps.length });
      this.element.hidden = this.#steps.length === 0;
    };
    // Described together: the addresses are read from the site of the first one.
    for (const [i, line] of describeSteps(steps).entries()) {
      const row = removableRow(line, () => {
        this.#steps = this.#steps.filter((step) => step !== steps[i]);
        row.remove();
        update();
        onRemove(this.#steps);
      });
      list.append(row);
    }
    update();
    this.element.append(details, hint);
  }

  get steps(): Step[] {
    return this.#steps;
  }
}
