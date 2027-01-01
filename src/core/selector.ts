// Unique and short CSS selector for the marked element. Pure: the real DOM or a fake test
// tree provides the nodes, and isUnique says whether a selector targets only this element.

export interface SelectorNode {
  readonly localName: string;
  readonly id: string;
  readonly classList: Iterable<string>;
  getAttribute(name: string): string | null;
  readonly parentElement: SelectorNode | null;
  readonly previousElementSibling: SelectorNode | null;
}

export type Escape = (value: string) => string;

const MAX_DEPTH = 6;
const TEST_ATTRIBUTES = ["data-testid", "data-test", "data-cy", "name", "aria-label"];

/** An id that looks generated (runs of digits, hash) does not survive a build. */
function looksGenerated(value: string): boolean {
  return /\d{3,}|[a-f0-9]{8,}|^:r|^radix-|^headlessui-|^mui-|^ember\d/i.test(value);
}

function stableClasses(node: SelectorNode): string[] {
  return [...node.classList].filter((c) => !looksGenerated(c) && c.length < 40).slice(0, 3);
}

/** The node's own selectors, from the most readable to the most general, without its position. */
function ownSelectors(node: SelectorNode, escape: Escape): string[] {
  const tag = escape(node.localName); // <o:p>, in a page made with Word
  const candidates: string[] = [];
  if (node.id && !looksGenerated(node.id)) candidates.push(`#${escape(node.id)}`);
  for (const attribute of TEST_ATTRIBUTES) {
    const value = node.getAttribute(attribute);
    if (value && value.length < 80) candidates.push(`${tag}[${attribute}="${escape(value)}"]`);
  }
  const classes = stableClasses(node);
  if (classes.length > 0) candidates.push(tag + classes.map((c) => `.${escape(c)}`).join(""));
  candidates.push(tag);
  return candidates;
}

function nthOfType(node: SelectorNode, escape: Escape): string {
  let index = 1;
  for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
    if (sibling.localName === node.localName) index++;
  }
  return `${escape(node.localName)}:nth-of-type(${index})`;
}

/**
 * 1. a unique selector of its own (#id, test attribute, classes);
 * 2. else the element's position, preceded by the closest identifiable ancestor;
 * 3. else the full path from the root.
 */
export function uniqueSelector(
  element: SelectorNode,
  isUnique: (selector: string) => boolean,
  escape: Escape,
): string {
  const own = ownSelectors(element, escape);
  for (const candidate of own) if (isUnique(candidate)) return candidate;

  const step = nthOfType(element, escape);
  if (isUnique(step)) return step;

  // From the shortest to the most precise: identifiable ancestor + position of the element,
  // then ancestor + exact path to the element.
  let suffix = step;
  let current = element.parentElement;
  for (let depth = 0; current && depth < MAX_DEPTH; depth++, current = current.parentElement) {
    for (const candidate of ownSelectors(current, escape)) {
      if (candidate === escape(current.localName)) continue;
      for (const tail of new Set([step, suffix])) {
        if (isUnique(`${candidate} ${tail}`)) return `${candidate} ${tail}`;
      }
    }
    suffix = `${nthOfType(current, escape)} > ${suffix}`;
    if (isUnique(suffix)) return suffix;
  }

  const path: string[] = [];
  for (let node: SelectorNode | null = element; node && node.localName !== "html"; node = node.parentElement) {
    path.unshift(nthOfType(node, escape));
  }
  return `html > ${path.join(" > ")}`;
}
