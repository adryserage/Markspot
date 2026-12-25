// The storyboards of the demo video and of the review video: scenes, durations and texts, in English and in French.

import type { Lang } from "../demo-browser.ts";

export const FPS = 30;
/** Crossfade between two scenes, in seconds. Each scene lasts that much longer so that its text stays readable. */
export const FADE = 0.4;

/** Scenes filmed in the browser; "resolved" needs the local program (film.ts --native). */
export type TakeId = "hover" | "comment" | "save" | "resolved" | "found" | "fixed";
export type CardId = "title" | "terminal" | "local" | "pick" | "end";

export type Scene =
  | { kind: "card"; card: CardId; seconds: number; caption?: string }
  | { kind: "footage"; take: TakeId; seconds: number; caption: string };

/** What the edit needs, for either video. */
export interface Storyboard {
  scenes: Scene[];
  tagline: string;
  openSource: string;
}

export interface Script extends Storyboard {
  /** Comment typed in the box, and the two other notes of the store screenshots. */
  comment: string;
  otherNotes: [string, string];
  prompt: string;
  /** Claude's reply on note 1, filmed with the local program. */
  reply: string;
  claudeSteps: string[];
  local: [string, string];
  /** Placeholder card for scene 6, until it is filmed with the local program. */
  pending: string;
}

export const SCRIPTS: Record<Lang, Script> = {
  en: {
    tagline: "Show Claude Code what to fix, right on the page.",
    comment: "This button runs past its card. Make it fit, like the Team button.",
    otherNotes: ["Say how many people each plan covers.", "Use the same green as the header."],
    prompt: "fix my annotations",
    reply: "Set .buy to width: 100% in plans.css. Both buttons now fit their cards.",
    claudeSteps: [
      "Reads note 1 and its two screenshots",
      "Finds the button in the source and fixes its width",
      "Checks the page, then resolves the note with a reply",
    ],
    local: ["Your notes stay on your computer.", "No account, no server."],
    openSource: "Free and open source.",
    pending: "Footage to film with the local program",
    scenes: [
      { kind: "card", card: "title", seconds: 3.5 },
      { kind: "footage", take: "hover", seconds: 5.5, caption: "Press Alt+C and click what's wrong." },
      { kind: "footage", take: "comment", seconds: 9, caption: "Write what you want. Draw on the screenshot if it helps." },
      { kind: "footage", take: "save", seconds: 5.5, caption: "Each note keeps the element, the page and two screenshots." },
      { kind: "card", card: "terminal", seconds: 7, caption: 'In Claude Code, say "fix my annotations".' },
      { kind: "footage", take: "resolved", seconds: 5.5, caption: "Claude fixes the code and answers on the page." },
      { kind: "card", card: "local", seconds: 3.5 },
      { kind: "card", card: "end", seconds: 5 },
    ],
  },
  fr: {
    tagline: "Montre à Claude Code quoi corriger, directement sur la page.",
    comment: "Ce bouton dépasse de sa carte. Fais-le tenir dedans, comme le bouton Équipe.",
    otherNotes: ["Dis combien de personnes couvre chaque forfait.", "Prends le même vert que l'en-tête."],
    prompt: "règle mes annotations",
    reply: "J'ai mis .buy à width: 100% dans plans.css. Les deux boutons tiennent dans leur carte.",
    claudeSteps: [
      "Lit la note 1 et ses deux captures",
      "Trouve le bouton dans le code et corrige sa largeur",
      "Vérifie la page, puis règle la note avec une réponse",
    ],
    local: ["Tes notes restent sur ton ordinateur.", "Ni compte, ni serveur."],
    openSource: "Gratuit et open source.",
    pending: "Images à filmer avec le programme local",
    scenes: [
      { kind: "card", card: "title", seconds: 3.5 },
      { kind: "footage", take: "hover", seconds: 5.5, caption: "Appuie sur Alt+C et clique sur ce qui cloche." },
      { kind: "footage", take: "comment", seconds: 9, caption: "Écris ce que tu veux. Dessine sur la capture si ça aide." },
      { kind: "footage", take: "save", seconds: 5.5, caption: "Chaque note garde l'élément, la page et deux captures." },
      { kind: "card", card: "terminal", seconds: 7, caption: "Dans Claude Code, dis « règle mes annotations »." },
      { kind: "footage", take: "resolved", seconds: 5.5, caption: "Claude corrige le code et répond sur la page." },
      { kind: "card", card: "local", seconds: 3.5 },
      { kind: "card", card: "end", seconds: 5 },
    ],
  },
};

/** The second video: Claude Desktop reviews the demo page, the person picks the notes, Claude Code fixes them. */
export interface ReviewScript extends Storyboard {
  /** Title of the terminal card. */
  app: string;
  prompt: string;
  claudeSteps: string[];
  /** Real defects of the demo page, one note each, and Claude's replies. */
  notes: { selector: string; tag: string; comment: string; reply: string }[];
  prepared: string;
  which: string;
  answer: string;
  /** Text the fix of note 2 adds to the page. */
  added: string;
}

export const REVIEW_SCRIPTS: Record<Lang, ReviewScript> = {
  en: {
    tagline: "Let Claude review the site for you.",
    openSource: "Free and open source.",
    app: "Claude Desktop",
    prompt: 'Review my plans page for my "site" session',
    claudeSteps: ["Opens the page in its browser", "Prepares one note per problem", "Sends nothing yet"],
    notes: [
      { selector: "#buy-starter", tag: "button", comment: "The Starter button runs past its card.", reply: "Set .buy to width: 100%. The button fits its card." },
      { selector: "main > p", tag: "p", comment: "Nothing says how many people a plan covers.", reply: "Added the number of people to the intro." },
      { selector: ".plans", tag: "div", comment: "At 390 px, the cards run off the screen.", reply: "The cards now wrap on a narrow screen." },
    ],
    prepared: "3 notes prepared:",
    which: "Which ones do I send?",
    answer: "1, 2 and 3",
    added: " Starter covers 1 person, Team covers 10.",
    scenes: [
      { kind: "card", card: "title", seconds: 3.5 },
      { kind: "card", card: "terminal", seconds: 7, caption: "Ask Claude Desktop to review a page." },
      { kind: "footage", take: "found", seconds: 8, caption: 'Its notes are on the page, marked "From Claude Desktop".' },
      { kind: "card", card: "pick", seconds: 8, caption: "Read each note before sending, above all if the site isn't yours." },
      { kind: "footage", take: "fixed", seconds: 8, caption: "Claude Code fixes them and answers on the page." },
      { kind: "card", card: "end", seconds: 4.5 },
    ],
  },
  fr: {
    tagline: "Laisse Claude auditer le site pour toi.",
    openSource: "Gratuit et open source.",
    app: "Claude Desktop",
    prompt: "Audite mes forfaits pour ma session « site »",
    claudeSteps: ["Ouvre la page dans son navigateur", "Prépare une note par problème", "N'envoie encore rien"],
    notes: [
      { selector: "#buy-starter", tag: "button", comment: "Le bouton Starter dépasse de sa carte.", reply: "J'ai mis .buy à width: 100%. Le bouton tient dans sa carte." },
      { selector: "main > p", tag: "p", comment: "Rien ne dit combien de personnes couvre un forfait.", reply: "J'ai ajouté le nombre de personnes dans l'introduction." },
      { selector: ".plans", tag: "div", comment: "À 390 px, les cartes sortent de l'écran.", reply: "Les cartes passent à la ligne sur un écran étroit." },
    ],
    prepared: "3 notes préparées :",
    which: "Lesquelles j'envoie ?",
    answer: "1, 2 et 3",
    added: " Starter couvre 1 personne, Équipe en couvre 10.",
    scenes: [
      { kind: "card", card: "title", seconds: 3.5 },
      { kind: "card", card: "terminal", seconds: 7, caption: "Demande à Claude Desktop d'auditer une page." },
      { kind: "footage", take: "found", seconds: 8, caption: "Ses notes sont sur la page, marquées « De Claude Desktop »." },
      { kind: "card", card: "pick", seconds: 8, caption: "Lis chaque note avant l'envoi, surtout si le site n'est pas à toi." },
      { kind: "footage", take: "fixed", seconds: 8, caption: "Claude Code les règle et répond sur la page." },
      { kind: "card", card: "end", seconds: 4.5 },
    ],
  },
};
