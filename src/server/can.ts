import type {Context} from 'hono';

import {can as canFor} from '../platform/guards';
import type {Viewer} from '../platform/types';

/**
 * `can(c, codename)` from a route whose Hono app isn't typed with the viewer variable: the ONE cast, here,
 * instead of a copy in each route file. After `withViewer`.
 */
export const can = (c: Context, codename: string) => canFor(c as unknown as Context<{Variables: {viewer: Viewer}}>, codename);
