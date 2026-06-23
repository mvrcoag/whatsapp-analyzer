import AdmZip from "adm-zip";
import { describe, expect, it } from "vitest";
import { parseWhatsAppText, parseWhatsAppZip } from "../src/whatsapp-parser.js";
import { openStreamingWhatsAppZip, readStreamToBuffer } from "../src/streaming-whatsapp-zip.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

describe("parseWhatsAppText", () => {
  it("parses iOS messages, multiline text, system events, and audio attachments", () => {
    const messages = parseWhatsAppText([
      "[12/31/23, 9:15:02 PM] Ana: Happy new year",
      "from Mexico!",
      "[12/31/23, 9:16:00 PM] Marco: <attached: 00000001-AUDIO-2023-12-31-21-16-00.opus>",
      "[12/31/23, 9:17:00 PM] Messages are end-to-end encrypted.",
    ].join("\n"));

    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({ senderName: "Ana", kind: "text", text: "Happy new year\nfrom Mexico!" });
    expect(messages[1]).toMatchObject({ senderName: "Marco", kind: "audio", attachmentName: "00000001-AUDIO-2023-12-31-21-16-00.opus" });
    expect(messages[2]).toMatchObject({ senderName: null, kind: "system" });
  });

  it("parses Android 24-hour messages and attached files", () => {
    const messages = parseWhatsAppText("31/12/2023, 21:16 - Ana: PTT-20231231-WA0001.opus (file attached)");
    expect(messages[0]).toMatchObject({ senderName: "Ana", kind: "audio", attachmentName: "PTT-20231231-WA0001.opus" });
  });

  it("uses unambiguous dates to infer day-first order for the whole chat", () => {
    const messages = parseWhatsAppText([
      "13/01/2024, 10:00 - Ana: January",
      "02/03/2024, 10:00 - Ana: March",
    ].join("\n"));
    expect(messages[1]?.sentAt.getMonth()).toBe(2);
    expect(messages[1]?.sentAt.getDate()).toBe(2);
  });
});

describe("parseWhatsAppZip", () => {
  it("returns messages and matching attachments from a ZIP", () => {
    const zip = new AdmZip();
    zip.addFile("_chat.txt", Buffer.from("[1/2/24, 10:00:00 AM] Ana: <attached: voice.opus>"));
    zip.addFile("voice.opus", Buffer.from("audio"));
    zip.addFile("photo.jpg", Buffer.from("image"));
    const parsed = parseWhatsAppZip(zip.toBuffer());

    expect(parsed.messages).toHaveLength(1);
    expect(parsed.attachments.get("voice.opus")?.bytes.toString()).toBe("audio");
    expect(parsed.attachments.has("photo.jpg")).toBe(false);
    expect(parsed.participants).toEqual(["Ana"]);
  });
});

describe("openStreamingWhatsAppZip", () => {
  it("opens only supported audio and never exposes ignored media entries", async () => {
    const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "whatsapp-streaming-zip-"));
    const filePath = path.join(temporaryDirectory, "chat.zip");
    const zip = new AdmZip();
    zip.addFile("_chat.txt", Buffer.from([
      "[1/2/24, 10:00:00 AM] Ana: <attached: voice.opus>",
      "[1/2/24, 10:01:00 AM] Ana: <attached: video.mp4>",
    ].join("\n")));
    zip.addFile("voice.opus", Buffer.from("audio"));
    zip.addFile("video.mp4", Buffer.alloc(2 * 1024 * 1024, 1));
    await writeFile(filePath, zip.toBuffer());

    const archive = await openStreamingWhatsAppZip(filePath);
    try {
      expect(archive.messages).toHaveLength(2);
      const audio = await archive.openAudioAttachment("voice.opus");
      expect(audio).toMatchObject({ name: "voice.opus", size: 5 });
      expect(audio && await readStreamToBuffer(audio.stream, 10)).toEqual(Buffer.from("audio"));
      expect(await archive.openAudioAttachment("video.mp4")).toBeUndefined();
    } finally {
      archive.close();
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });
});
