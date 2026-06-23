import path from "node:path";
import { parseBuffer } from "music-metadata";

export async function readAudioDuration(bytes: Buffer, fileName: string): Promise<number | undefined> {
  try {
    const metadata = await parseBuffer(bytes, audioMediaType(fileName), { duration: true, skipCovers: true });
    return metadata.format.duration;
  } catch {
    return undefined;
  }
}

export function audioMediaType(fileName: string): string {
  const mediaTypes: Record<string, string> = {
    ".aac": "audio/aac",
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".wav": "audio/wav",
  };
  return mediaTypes[path.extname(fileName).toLowerCase()] ?? "application/octet-stream";
}
