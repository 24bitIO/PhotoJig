export class History {
  private current: string
  private past: string[] = []
  private future: string[] = []
  private groupStart: string | null = null
  private maxEntries: number
  private maxBytes: number

  constructor(initial: string, maxEntries = 50, maxBytes = 32 * 1024 * 1024) {
    this.current = initial
    this.maxEntries = maxEntries
    this.maxBytes = maxBytes
  }

  get canUndo() { return this.past.length > 0 || (this.groupStart !== null && this.groupStart !== this.current) }
  get canRedo() { return this.future.length > 0 && (this.groupStart === null || this.groupStart === this.current) }

  someSnapshot(predicate: (snapshot: string) => boolean) {
    return this.past.some(predicate) || this.future.some(predicate)
      || (this.groupStart !== null && predicate(this.groupStart))
  }

  reset(snapshot: string) {
    this.current = snapshot
    this.past = []
    this.future = []
    this.groupStart = null
  }

  observe(snapshot: string) {
    if (snapshot === this.current) return
    if (this.groupStart === null) {
      this.pushPast(this.current)
      this.future = []
    }
    this.current = snapshot
  }

  begin(snapshot: string) {
    this.observe(snapshot)
    if (this.groupStart === null) this.groupStart = this.current
  }

  end(snapshot: string) {
    this.observe(snapshot)
    if (this.groupStart !== null && this.groupStart !== this.current) {
      this.pushPast(this.groupStart)
      this.future = []
    }
    this.groupStart = null
  }

  undo(snapshot: string): string | undefined {
    this.end(snapshot)
    const previous = this.past.pop()
    if (previous === undefined) return undefined
    this.future.push(this.current)
    this.current = previous
    return previous
  }

  redo(snapshot: string): string | undefined {
    this.end(snapshot)
    const next = this.future.pop()
    if (next === undefined) return undefined
    this.pushPast(this.current)
    this.current = next
    return next
  }

  private pushPast(snapshot: string) {
    this.past.push(snapshot)
    let bytes = this.past.reduce((sum, item) => sum + item.length * 2, 0)
    while (this.past.length > 1 && (this.past.length > this.maxEntries || bytes > this.maxBytes)) {
      bytes -= this.past.shift()!.length * 2
    }
  }
}
