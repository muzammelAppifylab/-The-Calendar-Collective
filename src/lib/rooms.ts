/** A room without a booking (docs/FEATURE-LIST.md K63): what its page, the Site API and the dashboard share. Browser-safe. */
export const ROOM_LIMITS = {title: 120, name: 80, durations: [15, 30, 45, 60, 90, 120, 180, 240], open: 3} as const;

export interface QuickRoom {
  id: number;
  title: string;
  /** The page people come in through; null in a local run without the site's secret. */
  path: string | null;
  endsAt: string;
}

/** `/room-invite/<ref>/` as anybody with the link sees it. */
export interface RoomPage {
  title: string;
  host: string | null;
  open: boolean;
}
