import { nextOpeningMs, pickTrackedRide, type TrackedBooking } from "@izymoto/shared";

// Décide QUAND le partage de position démarre et s'arrête (lot M3b, D-023). Aucune dépendance native :
// tout ce qui touche au téléphone (permission, service de position, premier plan, minuteur) est injecté,
// pour que la logique soit testée sous Vitest. Le serveur et les règles Firestore restent seuls juges :
// ce contrôleur ne fait que ne pas partager hors fenêtre ni hors course.

// "undetermined" : la fenêtre système peut encore s'afficher ; "denied" : refus définitif (réglages du téléphone).
export type PermissionState = "granted" | "undetermined" | "denied";

export type SharingStatus =
  | { kind: "idle" }
  // Course assignée mais départ dans plus de 60 min : le partage s'ouvrira à `opensAt`.
  | { kind: "waiting"; opensAt: number }
  // Course à suivre, mais l'appli est en arrière-plan : le service de position ne peut démarrer qu'au premier plan.
  | { kind: "needs-foreground"; bookingId: string }
  | { kind: "needs-permission"; bookingId: string; canAsk: boolean }
  | { kind: "sharing"; bookingId: string }
  | { kind: "error"; bookingId: string };

export interface ControllerDeps {
  now(): number;
  isForeground(): boolean;
  getPermission(): Promise<PermissionState>;
  // Le service de position natif tourne-t-il encore (arrêt par le système, par l'utilisateur…) ?
  isRunning(): Promise<boolean>;
  start(target: { bookingId: string; uid: string }): Promise<void>;
  stop(): Promise<void>;
  // Programme `fn` dans `ms` ; renvoie l'annulation.
  setTimer(fn: () => void, ms: number): () => void;
  onStatus(status: SharingStatus): void;
}

// Nouvel essai après un échec de démarrage ; blocage après un refus des règles (compte suspendu, course finie).
export const START_RETRY_MS = 20_000;
export const DENIED_BLOCK_MS = 60_000;
// Un minuteur ne dépasse jamais cette durée (la fenêtre est réévaluée à chaque échéance).
const MAX_TIMER_MS = 6 * 60 * 60 * 1000;

export class RideLocationController {
  private uid: string | null = null;
  private rides: TrackedBooking[] = [];
  private running: { bookingId: string; uid: string } | null = null;
  private blocked: { bookingId: string; until: number } | null = null;
  private cancelTimer: (() => void) | null = null;
  private queue: Promise<void> = Promise.resolve();
  private lastStatus: SharingStatus | null = null;
  private disposed = false;

  constructor(private readonly deps: ControllerDeps) {}

  // Courses `assigned` / `in_progress` du chauffeur (écoute temps réel). `uid` null : plus de session.
  setRides(uid: string | null, rides: TrackedBooking[]): Promise<void> {
    this.uid = uid;
    this.rides = rides;
    return this.enqueue();
  }

  // Retour au premier plan, ou permission accordée : réévaluation.
  refresh(): Promise<void> {
    return this.enqueue();
  }

  // Arrêt immédiat et définitif jusqu'au prochain `setRides` (fiche non active, déconnexion, suppression).
  stopNow(): Promise<void> {
    this.uid = null;
    this.rides = [];
    return this.enqueue();
  }

  // Le service de position s'est arrêté de lui-même (permission retirée, contexte perdu).
  notifyStopped(bookingId: string): Promise<void> {
    if (this.running?.bookingId === bookingId) this.running = null;
    return this.enqueue();
  }

  // ... ou parce que les règles ont refusé l'écriture : pas de nouvel essai avant `DENIED_BLOCK_MS`.
  notifyDenied(bookingId: string): Promise<void> {
    if (this.running?.bookingId === bookingId) this.running = null;
    this.blocked = { bookingId, until: this.deps.now() + DENIED_BLOCK_MS };
    return this.enqueue();
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.clearTimer();
    return this.stopNow();
  }

  private enqueue(): Promise<void> {
    this.queue = this.queue.then(() => this.evaluate()).catch((error) => console.warn("Partage de position : erreur", error));
    return this.queue;
  }

  private clearTimer() {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private emit(status: SharingStatus) {
    const prev = this.lastStatus;
    if (prev && JSON.stringify(prev) === JSON.stringify(status)) return;
    this.lastStatus = status;
    if (!this.disposed) this.deps.onStatus(status);
  }

  private schedule(ms: number) {
    this.clearTimer();
    if (this.disposed) return;
    this.cancelTimer = this.deps.setTimer(() => void this.enqueue(), Math.max(1_000, Math.min(ms, MAX_TIMER_MS)));
  }

  private async stopRunning() {
    if (!this.running) return;
    this.running = null;
    try {
      await this.deps.stop();
    } catch (error) {
      console.warn("Partage de position : arrêt impossible", error);
    }
  }

  // Une course dont l'écriture vient d'être refusée est écartée le temps du blocage.
  private select(now: number): { usable: TrackedBooking[]; target: TrackedBooking | null } {
    if (this.blocked && now >= this.blocked.until) this.blocked = null;
    const blocked = this.blocked;
    const usable = blocked ? this.rides.filter((r) => r.id !== blocked.bookingId) : this.rides;
    return { usable, target: this.uid ? pickTrackedRide(usable, this.uid, now) : null };
  }

  // La course est-elle toujours suivie (à moi, assignée / en cours) d'après la dernière lecture ?
  isTracked(bookingId: string): boolean {
    return this.uid !== null && this.rides.some((r) => r.id === bookingId && r.driverId === this.uid && (r.status === "assigned" || r.status === "in_progress"));
  }

  private async evaluate(): Promise<void> {
    this.clearTimer();
    const now = this.deps.now();
    const uid = this.uid;
    const { usable, target } = this.select(now);
    const blocked = this.blocked;
    if (blocked && uid && !target && this.rides.some((r) => r.id === blocked.bookingId && r.driverId === uid)) {
      this.schedule(blocked.until - now);
      await this.stopRunning();
      this.emit({ kind: "idle" });
      return;
    }
    if (!uid || !target) {
      await this.stopRunning();
      const next = uid ? nextOpeningMs(usable, uid, now) : null;
      if (next !== null) {
        this.schedule(next - now);
        this.emit({ kind: "waiting", opensAt: next });
      } else {
        this.emit({ kind: "idle" });
      }
      return;
    }

    // Une autre course (ou un autre compte) est déjà partagée : on l'arrête d'abord.
    if (this.running && (this.running.bookingId !== target.id || this.running.uid !== uid)) await this.stopRunning();
    if (this.running) {
      // Permission retirée, ou service arrêté par le système : on repart de zéro (redemande si besoin).
      if (!this.deps.isForeground()) {
        this.emit({ kind: "sharing", bookingId: target.id });
        return;
      }
      if ((await this.deps.getPermission()) === "granted" && (await this.deps.isRunning())) {
        this.emit({ kind: "sharing", bookingId: target.id });
        return;
      }
      await this.stopRunning();
    }

    if (!this.deps.isForeground()) {
      this.emit({ kind: "needs-foreground", bookingId: target.id });
      return; // relancé par `refresh()` au retour au premier plan
    }
    const permission = await this.deps.getPermission();
    if (permission !== "granted") {
      this.emit({ kind: "needs-permission", bookingId: target.id, canAsk: permission === "undetermined" });
      return; // relancé par `refresh()` quand la permission change (retour au premier plan)
    }
    // Les courses, le blocage ou le compte ont pu changer pendant l'attente de la permission : on relit
    // l'état courant (jamais la liste figée avant l'attente) et on repart de zéro si la cible n'est plus la même.
    if (this.uid !== uid) return; // `setRides` a déjà programmé une nouvelle évaluation
    const fresh = this.select(this.deps.now()).target;
    if (!fresh || fresh.id !== target.id) return this.evaluate();
    try {
      await this.deps.start({ bookingId: target.id, uid });
      this.running = { bookingId: target.id, uid };
      this.emit({ kind: "sharing", bookingId: target.id });
    } catch (error) {
      console.warn("Partage de position : démarrage impossible", error);
      this.emit({ kind: "error", bookingId: target.id });
      this.schedule(START_RETRY_MS);
    }
  }
}
