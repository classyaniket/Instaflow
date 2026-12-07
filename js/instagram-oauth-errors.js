const OAUTH_ERROR_MESSAGES = Object.freeze({
  bad_request: 'Meta returned an incomplete sign-in response. Start a new connection from InstaFlow Settings.',
  invalid_state: 'This connection attempt expired or could not be verified. Start a fresh connection from Settings.',
  access_denied: 'Access was cancelled or declined in Meta. Start again and accept the requested access to connect.',
  provider_error: 'Meta could not finish authorization. Try again; if it continues, check the Meta app’s Login for Business setup.',
  rate_limited: 'There have been too many connection attempts. Wait a minute, then try again.',
  setup_required: 'InstaFlow’s server configuration is incomplete. Please contact the site administrator.',
  token_exchange_failed: 'Meta accepted the login but did not issue an access token. Check the Meta app, Login for Business configuration, and registered redirect URI, then try again.',
  token_inspection_failed: 'Meta returned a token InstaFlow could not validate for this app. Check the Login for Business configuration and token type.',
  account_discovery_failed: 'InstaFlow could not list the Instagram assets shared with Meta. Share one eligible professional account with the app, then reconnect.',
  no_instagram_account: 'No eligible Instagram account was shared with InstaFlow. Choose one in the Meta dialog, then reconnect.',
  multiple_instagram_accounts: 'More than one Instagram account was shared. InstaFlow connects one account at a time; share exactly one, then reconnect.',
  profile_lookup_failed: 'Meta authorized the account, but InstaFlow could not read its Instagram profile. Check the account access and granted permissions, then reconnect.',
  account_already_linked: 'This Instagram account is already linked to another InstaFlow user. Use that user or unlink the account there first.',
  database_lookup_failed: 'InstaFlow could not check whether this account is already linked. No connection was completed; retry, or contact support if it persists.',
  database_write_failed: 'Meta authorization succeeded, but InstaFlow could not finish saving the connection. Retry; if this keeps happening, contact support.',
  token_encryption_failed: 'InstaFlow could not securely store the access token. The connection was not completed; contact the site administrator.',
  webhook_setup_failed: 'The Instagram account connected, but webhook delivery could not be enabled. Open Settings and retry webhook setup.',
  notification_failed: 'The Instagram connection may have completed, but InstaFlow could not save a notification. Check Settings for the connection status.',
  callback_failed: 'InstaFlow could not finish the connection callback. Retry, and contact support if the problem persists.',
});

const DEFAULT_MESSAGE = 'Could not connect Instagram. Retry the connection; if the problem persists, contact support.';

export function getInstagramOAuthErrorMessage(reason) {
  return typeof reason === 'string' && Object.hasOwn(OAUTH_ERROR_MESSAGES, reason)
    ? OAUTH_ERROR_MESSAGES[reason]
    : DEFAULT_MESSAGE;
}
