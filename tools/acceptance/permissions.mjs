// OpenCode's permission asks, over the host's own HTTP routes.
//
// `live-drive.mjs` hands a scenario the ask list and the reply; `live-session.mjs` answers
// asks itself. Both call the same two routes, so they are written once here.

/** The asks a session has open, with the status of the list call itself. */
export const pendingPermissions = async (api, sessionID) => {
  const listed = await api("GET", `/session/${sessionID}/permission`, undefined, 20000)
  return { status: listed.status, asks: listed.json?.data ?? [] }
}

export const replyPermission = async (api, sessionID, requestID, decision, message) => {
  const body = { decision }
  if (message !== undefined) body.message = message
  return api("POST", `/session/${sessionID}/permission/${requestID}/reply`, body)
}
