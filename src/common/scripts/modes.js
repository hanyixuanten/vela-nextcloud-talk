// Account/public mode discriminators.
//
// Shared by api.js (HTTP client) and protocol.js (phone handoff) so the two
// cannot drift apart: both compare saved settings against the same strings.
export const MODE_ACCOUNT = 'account'
export const MODE_PUBLIC = 'public'
