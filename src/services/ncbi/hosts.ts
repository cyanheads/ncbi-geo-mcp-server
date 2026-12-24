/**
 * @fileoverview The four NCBI hosts this server reads.
 * @module services/ncbi/hosts
 */

/** An NCBI host. Errors carry `hostname` as `data.host`, and `label` in `data.part` and the message. */
export interface NcbiHost {
  hostname: string;
  label: string;
}

export const EUTILS_HOST: NcbiHost = {
  hostname: 'eutils.ncbi.nlm.nih.gov',
  label: 'search service',
};
export const DATASETS_HOST: NcbiHost = { hostname: 'api.ncbi.nlm.nih.gov', label: 'gene service' };
export const VIEWER_HOST: NcbiHost = { hostname: 'www.ncbi.nlm.nih.gov', label: 'record viewer' };
export const STATIC_HOST: NcbiHost = { hostname: 'ftp.ncbi.nlm.nih.gov', label: 'file server' };

/** Root of GEO's static files, ending in a slash. */
export const STATIC_URL = `https://${STATIC_HOST.hostname}/geo/`;
