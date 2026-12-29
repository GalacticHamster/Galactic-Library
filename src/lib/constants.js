export const DATABASE_SCHEMA_VERSION = 14;
export const DATABASE_STORAGE_KEY = 'galacticLibraryDatabase';
export const EXTERNAL_CLIENT_IDS_STORAGE_KEY = 'galacticLibraryAllowedExternalClientIds';
export const EXTERNAL_API_VERSION = 1;
export const BACKUP_FORMAT = 'galactic-library-backup';
export const BACKUP_VERSION = 1;
export const GOOGLE_BOOKS_API_KEY_STORAGE_KEY = 'googleBooksApiKey';
export const GOOGLE_BOOKS_ENRICHMENT_JOB_STORAGE_KEY = 'googleBooksEnrichmentJob';
export const SHOW_ENRICHMENT_ACTIONS_STORAGE_KEY = 'galacticLibraryShowEnrichmentActions';

export const PROVIDERS = Object.freeze(['steam', 'gog', 'epic', 'amazon-games', 'audible', 'libro-fm', 'kindle', 'amazon-video', 'fandango-at-home', 'kobo', 'manning', 'storybundle', 'neon-ichiban', 'izneo', 'fanatical', 'humble', 'nintendo', 'playstation', 'xbox']);
export const MEDIA_TYPES = Object.freeze(['game', 'game-addon', 'software', 'audiobook', 'book', 'movie', 'tv']);
export const OWNERSHIP_STATES = Object.freeze(['owned', 'subscription', 'borrowed', 'rental', 'unknown', 'returned', 'revoked', 'expired']);

// Legacy input spellings only; permanent acquisition method is provenance.
export const normalizeOwnership = value => ['claimed','permanently_claimed'].includes(value) ? 'owned' : value;
// Set while the library is prepared for an older version; see prepareLibraryForDowngrade.
export const DOWNGRADE_STORAGE_KEY = 'galacticLibraryDowngradePrepared';
export const DOWNGRADE_PAUSED = 'Your library is prepared for an older version of Galactic Library, so it is unavailable in this version. Install the older version over this one. To stay on this version, open Galactic Library and choose Restore full library, or Keep using this version.';
