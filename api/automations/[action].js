/**
 * /api/automations/:action — ONE Serverless Function for the automation CRUD
 * endpoints.
 *
 *   GET    /api/automations/list     list the caller's automations
 *   POST   /api/automations/create   create an automation
 *   POST   /api/automations/update   partial update
 *   POST   /api/automations/toggle   activate / pause
 *   POST   /api/automations/delete   delete (also DELETE with ?id=)
 *
 * The handlers are unchanged and live in api/_lib/handlers/automations/
 * (not deployed as functions).
 */

import { createActionRouter } from '../_lib/router.js';
import list from '../_lib/handlers/automations/list.js';
import create from '../_lib/handlers/automations/create.js';
import update from '../_lib/handlers/automations/update.js';
import toggle from '../_lib/handlers/automations/toggle.js';
import remove from '../_lib/handlers/automations/delete.js';

/** Public action names, exported for the routing tests. */
export const actions = Object.freeze(['list', 'create', 'update', 'toggle', 'delete']);

export default createActionRouter({
  group: 'automations',
  actions: { list, create, update, toggle, delete: remove },
});
