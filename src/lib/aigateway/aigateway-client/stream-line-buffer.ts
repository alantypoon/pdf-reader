export class StreamLineBuffer {
  private fragments: string[] = [];

  push(chunk: string, onLine: (line: string) => void): void {
    let start = 0;
    for (let end = chunk.indexOf("\n", start); end !== -1; end = chunk.indexOf("\n", start)) {
      this.fragments.push(chunk.slice(start, end));
      const line = this.fragments.join("");
      this.fragments = [];
      onLine(line);
      start = end + 1;
    }
    if (start < chunk.length) this.fragments.push(chunk.slice(start));
  }

  finish(onLine: (line: string) => void): void {
    if (!this.fragments.length) return;
    const line = this.fragments.join("");
    this.fragments = [];
    onLine(line);
  }
}
