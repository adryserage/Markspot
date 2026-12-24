// Messages entre l'extension et l'hôte natif.
// Trames JSON précédées de leur longueur sur 4 octets little-endian (format de Chrome).
// Chrome refuse un message de plus de 1 Mo de l'hôte vers l'extension : les fils partent
// un par un, et une capture n'est renvoyée que si elle tient dans la limite.
// Chaque requête porte un requestId que sa réponse reprend ; les poussées n'en ont pas.

import type { AnnotationId, CaptureKind, NewAnnotation, Thread } from "./model.ts";

/** Ce que la page voit d'une session qui écoute (même forme que dans src/store/dispatch.ts). */
/** La session qui reçoit « Envoyer à Claude » : un projet, et son poste quand il faut les distinguer. */
export interface SendTarget {
  name: string;
  host?: string;
  /** Empreinte du dossier du projet : deux dossiers de même nom sur un poste restent deux choix. */
  dir?: string;
}

export interface PublicListener {
  name: string;
  host: string;
  urlPrefix: string;
  since: string;
  /** Empreinte du dossier, et nom du dossier parent pour l'affichage. Absents avant la 0.6.0. */
  dir?: string;
  parent?: string;
  /** Lancée avec --dangerously-skip-permissions : elle agit sans demander. */
  bypass?: boolean;
}

/**
 * Réveil automatique, choisi dans le menu de l'icône et gardé dans le dossier des notes :
 * ask pose la question au lancement de claude, on lance avec Markspot, off sans.
 */
export const WAKE_UPS = ["ask", "on", "off"] as const;
export type WakeUp = (typeof WAKE_UPS)[number];

export const HOST_NAME = "com.markspot.host";
export const MAX_FRAME_TO_EXTENSION = 1024 * 1024;
export const MAX_FRAME_TO_HOST = 64 * 1024 * 1024;
/** Une capture plus grosse n'est pas renvoyée à l'extension (base64 + enveloppe < 1 Mo). */
export const MAX_CAPTURE_TO_EXTENSION = 700 * 1024;

/** L'état de l'installation, montré par la page « Installation » de l'extension. */
export interface InstallStatus {
  notesWritable: boolean;
  /** Sessions Claude Code à l'écoute, quelle que soit la page. */
  sessions: number;
  /** Les étapes de doctor ; null quand le contrôle complet n'a pas été demandé. */
  steps: { name: string; ok: boolean }[] | null;
}

export type ExtensionToHost =
  | { type: "ping"; requestId: number }
  /** L'état de l'installation. full repasse les étapes de doctor, plus lentes. */
  | { type: "status"; requestId: number; full: boolean }
  /** Rend un « thread » par note, puis « synced ». */
  | { type: "sync"; requestId: number }
  /** Idempotent sur annotation.id. Les PNG sont en base64. */
  | { type: "create"; requestId: number; annotation: NewAnnotation; pngs: Record<CaptureKind, string> }
  | { type: "capture"; requestId: number; id: AnnotationId }
  /** Nouveau commentaire ; refusé si la note est déjà réglée. */
  | { type: "edit"; requestId: number; id: AnnotationId; comment: string }
  /** Retire ces notes : les réglées seulement, ou toutes avec includeOpen. */
  | { type: "clear"; requestId: number; ids: AnnotationId[]; includeOpen?: boolean }
  /** La personne règle la note à la main. */
  | { type: "resolve"; requestId: number; id: AnnotationId; reply: string }
  /** Rouvre la note si sa résolution est toujours celle de resolvedAt. */
  | { type: "reopen"; requestId: number; id: AnnotationId; resolvedAt: string }
  /** « Envoyer à Claude » : ces notes, depuis cette page, au projet `to` (ou au seul qui écoute). */
  | { type: "send"; requestId: number; ids: AnnotationId[]; url: string; to?: string; host?: string; dir?: string }
  /** Les sessions qui écoutent cette adresse. */
  | { type: "listeners"; requestId: number; url: string }
  /** Le réveil automatique gardé dans le dossier des notes ; « wakeUp » répond aux deux. */
  | { type: "getWakeUp"; requestId: number }
  | { type: "setWakeUp"; requestId: number; wakeUp: WakeUp }
  /** L'option « Claude Desktop peut envoyer des notes », gardée dans le dossier des notes ; « desktopSend » répond aux deux. */
  | { type: "getDesktopSend"; requestId: number }
  | { type: "setDesktopSend"; requestId: number; on: boolean };

export type HostReply =
  | { type: "pong"; requestId: number; version: string; node: string }
  | { type: "status"; requestId: number; status: InstallStatus }
  | { type: "synced"; requestId: number }
  | { type: "created"; requestId: number; thread: Thread }
  | { type: "capture"; requestId: number; png: string | null }
  | { type: "edited"; requestId: number; thread: Thread }
  | { type: "cleared"; requestId: number; ids: AnnotationId[] }
  | { type: "resolved"; requestId: number; thread: Thread }
  | { type: "reopened"; requestId: number; thread: Thread }
  | { type: "sent"; requestId: number; to: string; host?: string; dir?: string; listening: number }
  /** Plusieurs projets écoutent et aucun n'est choisi ; ou la liste demandée. */
  | { type: "choose"; requestId: number; listeners: PublicListener[] }
  | { type: "listeners"; requestId: number; listeners: PublicListener[] }
  /** La valeur relue dans le dossier, après l'écriture pour setWakeUp. */
  | { type: "wakeUp"; requestId: number; wakeUp: WakeUp }
  | { type: "desktopSend"; requestId: number; on: boolean }
  | { type: "rejected"; requestId: number | null; reason: string };

export type HostPush =
  | { type: "thread"; thread: Thread }
  | { type: "removed"; id: AnnotationId };

export type HostToExtension = HostReply | HostPush;

export function isReply(message: HostToExtension): message is HostReply {
  return "requestId" in message;
}
