// Recording WebContents: every event ChatService sends, with its virtual timestamp.
export type RecordedEvent = { channel: string; data: unknown; t: number }

export function makeFakeWebContents() {
  const events: RecordedEvent[] = []
  return {
    events,
    isDestroyed: () => false,
    send: (channel: string, data: unknown) => { events.push({ channel, data, t: Date.now() }) },
  }
}
