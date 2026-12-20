/**
 * The chat on the screen right now, kept by the chat itself. A message that arrives in it while
 * its newest message is in view is read at once: it gets no chime (`HubNotifications`).
 */
export const openChat: { id: string | null; atBottom: boolean } = { id: null, atBottom: true }
