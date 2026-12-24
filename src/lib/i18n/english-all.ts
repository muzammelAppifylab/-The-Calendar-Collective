import {browser} from './en/browser';
import {scripts} from './en/scripts';
import {useEnglish} from './page';

/** BROWSER: `english.ts` for the pages whose scripts say more than a booking page's: polls, ratings, tickets, forms. */
useEnglish({...browser, ...scripts});
