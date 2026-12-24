// Messages entre l'overlay (dans la page) et le service worker.

import type { Stroke } from "../../src/core/drawing.ts";
import type { Lang } from "../../src/core/i18n.ts";
import type { PublicListener, SendTarget } from "../../src/core/protocol.ts";
import type { SetupState } from "../../src/core/setup.ts";
import type { Annotation, AnnotationId, Mark, Rect, Resolution, Viewport, ViewportRect } from "../../src/core/model.ts";
import type { MaskReason } from "../../src/core/secrets.ts";

/** Une partie de la fenêtre à couvrir dans la capture, en px CSS. */
export interface MaskBox { rect: Rect; reason: MaskReason }

/**
 * Ce que la page affiche d'une note. pending : pas encore écrite par l'hôte.
 * copied : la personne l'a copiée pour la coller ailleurs (gardé dans ce navigateur).
 */
export interface NoteView {
  annotation: Annotation;
  resolution: Resolution | null;
  pending: boolean;
  copied: boolean;
}

export type OverlayRequest =
  /** Capture l'onglet, couvre masks (masked : combien dans le gros plan), garde le brouillon, rend la vignette du gros plan. */
  | { type: "capture"; zone: ViewportRect; pageZone: Mark["rect"]; viewport: Viewport; masks: MaskBox[] }
  | {
      type: "save";
      draftId: string;
      url: string;
      title: string;
      mark: Mark;
      viewport: Viewport;
      comment: string;
      /** Traits dessinés sur le gros plan, incrustés par le service worker. */
      strokes: Stroke[];
    }
  | { type: "edit"; id: AnnotationId; comment: string }
  /** Retire ces notes de ce site : les réglées seulement, ou toutes avec includeOpen. */
  | { type: "clear"; ids: AnnotationId[]; includeOpen: boolean }
  /** La personne règle la note à la main, ou la rouvre. */
  | { type: "resolve"; id: AnnotationId; reply: string }
  | { type: "reopen"; id: AnnotationId }
  /** Ouvre la page d'export dans un nouvel onglet. */
  | { type: "openExport" }
  /** Ouvre la page « Installation » dans un nouvel onglet. */
  | { type: "openSetup" }
  /** L'état de l'installation, pour la page « Installation » seulement. full : les étapes de doctor aussi. */
  | { type: "setup"; full: boolean }
  /** Le lien de `markspot link`, collé dans la page « Installation » : les notes vont à cet ordinateur. */
  | { type: "connectRemote"; link: string }
  | { type: "disconnectRemote" }
  /** « Envoyer à Claude » : ces notes ouvertes de ce site, au projet choisi pour lui. */
  | { type: "send"; ids: AnnotationId[] }
  /** Les sessions qui écoutent cette page, et le projet choisi pour ce site. */
  | { type: "targets" }
  /** Le projet qui reçoit les envois de ce site (null : plus de choix gardé). */
  | { type: "setTarget"; target: SendTarget | null }
  /** Ces notes viennent d'être copiées dans le presse-papiers. */
  | { type: "copied"; ids: AnnotationId[] }
  /** Une note réglée par Claude vient de s'ouvrir : faut-il montrer le lien d'avis ? Vrai une seule fois. */
  | { type: "rate" }
  | { type: "discard"; draftId: string }
  /** Toutes les notes du site de la page qui demande. */
  | { type: "list" }
  | { type: "thumbnail"; id: AnnotationId }
  | { type: "status" };

export type OverlayReply =
  | { ok: true; type: "captured"; draftId: string; png: string; masked: number }
  | { ok: true; type: "saved"; note: NoteView }
  | { ok: true; type: "edited"; note: NoteView }
  /** error : une partie seulement a été effacée (ids dit lesquelles). */
  | { ok: true; type: "cleared"; ids: AnnotationId[]; error?: string }
  | { ok: true; type: "state"; note: NoteView }
  | { ok: true; type: "sent"; count: number; to: string; host?: string; listening: number }
  /** Plusieurs projets écoutent et aucun n'est choisi pour ce site. */
  | { ok: true; type: "choose"; listeners: PublicListener[] }
  | { ok: true; type: "targets"; listeners: PublicListener[]; chosen: SendTarget | null }
  | { ok: true; type: "notes"; notes: NoteView[] }
  | { ok: true; type: "thumbnail"; png: string | null }
  | { ok: true; type: "rate"; show: boolean }
  /**
   * missing : le navigateur ne trouve pas le programme local (pas installé sur ce poste).
   * lang : la langue de l'interface, choisie dans le menu de l'icône.
   */
  | { ok: true; type: "status"; native: boolean; connected: boolean; missing: boolean; lang: Lang }
  | { ok: true; type: "setup"; state: SetupState }
  | { ok: true; type: "done" }
  | { ok: false; error: string };

/** Poussé par le service worker sur le port « overlay » ouvert par la page. */
export type OverlayPush =
  | { type: "note"; note: NoteView }
  | { type: "removed"; id: AnnotationId }
  /** Un message pour la personne, montré dans le menu des notes. */
  | { type: "notice"; text: string }
  /** La langue de l'interface a changé : envoyé à tous les overlays, sur toutes les pages. */
  | { type: "lang"; lang: Lang };

/** Du service worker à la page « Installation » : le raccourci clavier vient d'arriver. */
export interface ShortcutPush {
  type: "shortcut";
}

export const OVERLAY_PORT = "markspot-overlay";

/** Port ouvert par l'iframe du champ de commentaire vers l'overlay : ce préfixe, puis le jeton. */
export const COMPOSE_PORT = "markspot-compose:";

/** De l'overlay à l'iframe. */
export type ComposeOrder =
  | { type: "init"; value: string; label: string; placeholder: string; enterSubmits: boolean; lang: Lang }
  | { type: "focus" };

/** De l'iframe à l'overlay. */
export type ComposeEvent =
  | { type: "ready" }
  | { type: "input"; value: string }
  | { type: "height"; height: number }
  | { type: "submit" }
  | { type: "escape" };

export async function ask(request: OverlayRequest): Promise<OverlayReply> {
  try {
    return (await chrome.runtime.sendMessage(request)) as OverlayReply;
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
