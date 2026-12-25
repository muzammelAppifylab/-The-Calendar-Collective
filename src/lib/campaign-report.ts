/** Analytics' "Where bookings came from" (`GET /site-api/analytics/campaigns`). Browser-safe and pure. */

export interface CampaignRow {
  /** `utm_source` and `utm_campaign` of the link they booked through; null = the link had none. */
  source: string | null;
  campaign: string | null;
  bookings: number;
}

export interface CampaignReport {
  from: string;
  to: string;
  /** Most booked first, at most `CAMPAIGN_ROWS`. */
  items: CampaignRow[];
  more: boolean;
}

export const CAMPAIGN_ROWS = 20;
