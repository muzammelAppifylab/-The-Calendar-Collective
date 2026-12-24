/** A service's banner: one set of rules for the file picker and the route (`src/server/routes/banners.ts`). Browser-safe. */
export const BANNER_ID_RE = /^file_[0-9a-z]{26}$/;

export const BANNER_RULES = {
  types: ['image/jpeg', 'image/png', 'image/webp'],
  maxBytes: 5 * 1024 * 1024,
  typeMessage: 'Choose a JPG, PNG or WebP picture.',
  sizeMessage: 'Choose a picture of at most 5 MB.',
} as const;
