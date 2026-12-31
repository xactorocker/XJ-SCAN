export interface BytePort {
  write(data: Uint8Array): Promise<void>;
  readByte(timeoutMs: number): Promise<number | null>;
  resetInput(): void;
  close(): Promise<void>;
  /**
   * Why the port stopped working (USB unplugged, read error), or null while it is fine.
   * Lets the session tell a lost USB connection apart from a PCM that stopped answering.
   */
  failure?(): string | null;
}
