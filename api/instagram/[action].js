/**
 * /api/instagram/:action — ONE Serverless Function for the Instagram data and
 * messaging endpoints.
 *
 *   GET  /api/instagram/get-account           connected account + state
 *   GET  /api/instagram/get-media             media from the official me/media edge
 *   GET  /api/instagram/get-comments          comments + private-reply status
 *   POST /api/instagram/create-private-reply  manual private reply to a comment
 *   POST /api/instagram/send-message          direct message in a conversation
 *   GET  /api/instagram/subscribe-webhooks    read the subscription Meta has on file
 *   POST /api/instagram/subscribe-webhooks    (re)enable webhook delivery
 *
 * The handlers are unchanged and live in api/_lib/handlers/instagram/
 * (not deployed as functions).
 */

import { createActionRouter } from '../_lib/router.js';
import getAccount from '../_lib/handlers/instagram/get-account.js';
import getMedia from '../_lib/handlers/instagram/get-media.js';
import getComments from '../_lib/handlers/instagram/get-comments.js';
import createPrivateReply from '../_lib/handlers/instagram/create-private-reply.js';
import sendMessage from '../_lib/handlers/instagram/send-message.js';
import subscribeWebhooks from '../_lib/handlers/instagram/subscribe-webhooks.js';

/** Public action names, exported for the routing tests. */
export const actions = Object.freeze([
  'get-account',
  'get-media',
  'get-comments',
  'create-private-reply',
  'send-message',
  'subscribe-webhooks',
]);

export default createActionRouter({
  group: 'instagram',
  actions: {
    'get-account': getAccount,
    'get-media': getMedia,
    'get-comments': getComments,
    'create-private-reply': createPrivateReply,
    'send-message': sendMessage,
    'subscribe-webhooks': subscribeWebhooks,
  },
});
