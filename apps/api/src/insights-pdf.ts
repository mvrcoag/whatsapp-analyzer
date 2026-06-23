import PDFDocument from "pdfkit";
import type { AnalysisLanguage } from "@whatsapp-analyzer/core";

interface PdfCorrection {
  insightId: string;
  decision: "confirmed" | "rejected" | "edited";
  title?: string;
  summary?: string;
}

interface PdfEvidence {
  messageId: string;
  excerpt: string;
  senderName?: string;
  sentAt?: Date;
}

interface PdfInsight {
  id: string;
  category: string;
  title: string;
  summary: string;
  confidence: number;
  evidence: PdfEvidence[];
}

export interface InsightsPdfInput {
  conversationTitle: string;
  language: AnalysisLanguage;
  overview: string;
  completedAt?: Date;
  insights: PdfInsight[];
  corrections: PdfCorrection[];
}

const COLORS = {
  ink: "#1d2923",
  muted: "#718078",
  green: "#28654b",
  line: "#deddd5",
} as const;

export async function createInsightsPdf(input: InsightsPdfInput): Promise<Buffer> {
  const labels = labelsForLanguage(input.language);
  const document = new PDFDocument({ size: "LETTER", margins: { top: 54, right: 54, bottom: 64, left: 54 }, bufferPages: true });
  const chunks: Buffer[] = [];
  document.on("data", (chunk: Buffer) => chunks.push(chunk));
  const completed = new Promise<Buffer>((resolve, reject) => {
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
  });

  document.info.Title = `${safeText(input.conversationTitle)} - ${labels.reportTitle}`;
  document.info.Author = "WhatsApp Analyzer";

  drawHeader(document, input, labels);
  drawOverview(document, input.overview, labels);
  drawInsights(document, input, labels);
  drawPageFooters(document, labels);
  document.end();
  return completed;
}

function drawHeader(document: PDFKit.PDFDocument, input: InsightsPdfInput, labels: ReturnType<typeof labelsForLanguage>) {
  document.fillColor(COLORS.green).font("Helvetica-Bold").fontSize(10).text("WHATSAPP ANALYZER", { characterSpacing: 1.5 });
  document.moveDown(1.2).fillColor(COLORS.ink).font("Helvetica-Bold").fontSize(27).text(safeText(input.conversationTitle));
  document.moveDown(0.35).fillColor(COLORS.muted).font("Helvetica").fontSize(10).text(
    `${labels.reportTitle} - ${formatDate(input.completedAt ?? new Date(), input.language)}`,
  );
  document.moveDown(1.4).strokeColor(COLORS.green).lineWidth(2).moveTo(54, document.y).lineTo(558, document.y).stroke();
  document.moveDown(1.3);
}

function drawOverview(document: PDFKit.PDFDocument, overview: string, labels: ReturnType<typeof labelsForLanguage>) {
  document.fillColor(COLORS.green).font("Helvetica-Bold").fontSize(10).text(labels.overview.toUpperCase(), { characterSpacing: 1 });
  document.moveDown(0.55).fillColor(COLORS.ink).font("Helvetica").fontSize(12).text(safeText(overview), { lineGap: 4 });
  document.moveDown(0.8).fillColor(COLORS.muted).fontSize(8.5).text(labels.confidenceExplanation, { lineGap: 2 });
  document.moveDown(1.7);
}

function drawInsights(document: PDFKit.PDFDocument, input: InsightsPdfInput, labels: ReturnType<typeof labelsForLanguage>) {
  const corrections = new Map(input.corrections.map((correction) => [correction.insightId, correction]));
  const exportableInsights = input.insights.filter((insight) => corrections.get(insight.id)?.decision !== "rejected");
  document.fillColor(COLORS.green).font("Helvetica-Bold").fontSize(10).text(labels.insights.toUpperCase(), { characterSpacing: 1 });
  document.moveDown(0.8);

  for (const [index, insight] of exportableInsights.entries()) {
    ensureRoom(document, 150);
    const correction = corrections.get(insight.id);
    const title = correction?.decision === "edited" && correction.title ? correction.title : insight.title;
    const summary = correction?.decision === "edited" && correction.summary ? correction.summary : insight.summary;
    const reviewStatus = correction?.decision === "confirmed" ? labels.confirmed
      : correction?.decision === "edited" ? labels.edited
      : labels.unreviewed;

    document.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8).text(
      `${index + 1}. ${safeText(categoryLabel(insight.category, input.language)).toUpperCase()}  |  ${confidenceLabel(insight.confidence, input.language)} ${Math.round(insight.confidence * 100)}%  |  ${reviewStatus}`,
      { characterSpacing: 0.4 },
    );
    document.moveDown(0.45).fillColor(COLORS.ink).font("Helvetica-Bold").fontSize(16).text(safeText(title));
    document.moveDown(0.45).font("Helvetica").fontSize(10.5).text(safeText(summary), { lineGap: 3 });
    document.moveDown(0.7).fillColor(COLORS.green).font("Helvetica-Bold").fontSize(8.5).text(labels.evidence.toUpperCase());

    for (const evidence of insight.evidence) {
      ensureRoom(document, 72);
      const source = [evidence.senderName, evidence.sentAt ? formatDate(evidence.sentAt, input.language) : undefined]
        .filter(Boolean).join(" - ");
      document.moveDown(0.35).fillColor(COLORS.ink).font("Helvetica-Oblique").fontSize(9.5)
        .text(`"${safeText(evidence.excerpt)}"`, { indent: 12, lineGap: 2 });
      if (source) document.fillColor(COLORS.muted).font("Helvetica").fontSize(8).text(safeText(source), { indent: 12 });
    }
    document.moveDown(1.2).strokeColor(COLORS.line).lineWidth(0.6).moveTo(54, document.y).lineTo(558, document.y).stroke();
    document.moveDown(1.1);
  }

  if (exportableInsights.length === 0) {
    document.fillColor(COLORS.muted).font("Helvetica").fontSize(11).text(labels.noInsights);
  }
}

function drawPageFooters(document: PDFKit.PDFDocument, labels: ReturnType<typeof labelsForLanguage>) {
  const range = document.bufferedPageRange();
  for (let pageIndex = range.start; pageIndex < range.start + range.count; pageIndex += 1) {
    document.switchToPage(pageIndex);
    document.fillColor(COLORS.muted).font("Helvetica").fontSize(8)
      .text(`${labels.page} ${pageIndex + 1} ${labels.of} ${range.count}`, 54, 742, { width: 504, align: "right" });
  }
}

function ensureRoom(document: PDFKit.PDFDocument, requiredHeight: number) {
  if (document.y + requiredHeight > 720) document.addPage();
}

function safeText(value: string): string {
  return value.normalize("NFKC").replace(/[^\u0009\u000A\u000D\u0020-\u007E\u00A0-\u00FF]/g, "?");
}

function formatDate(value: Date, language: AnalysisLanguage): string {
  return new Intl.DateTimeFormat(language === "es" ? "es-MX" : "en-US", { dateStyle: "medium" }).format(value);
}

function confidenceLabel(confidence: number, language: AnalysisLanguage): string {
  if (language === "es") return confidence >= 0.8 ? "Confianza alta" : confidence >= 0.6 ? "Confianza media" : "Confianza baja";
  return confidence >= 0.8 ? "High confidence" : confidence >= 0.6 ? "Medium confidence" : "Low confidence";
}

function categoryLabel(category: string, language: AnalysisLanguage): string {
  const english: Record<string, string> = {
    "relationship-overview": "Relationship",
    "important-facts": "Important facts",
    "topics-and-interests": "Topics and interests",
    "commitments-and-plans": "Commitments and plans",
    "communication-patterns": "Communication patterns",
    "relationship-evolution": "Relationship evolution",
  };
  const spanish: Record<string, string> = {
    "relationship-overview": "Relacion",
    "important-facts": "Datos importantes",
    "topics-and-interests": "Temas e intereses",
    "commitments-and-plans": "Compromisos y planes",
    "communication-patterns": "Patrones de comunicacion",
    "relationship-evolution": "Evolucion de la relacion",
  };
  return (language === "es" ? spanish : english)[category] ?? category;
}

function labelsForLanguage(language: AnalysisLanguage) {
  return language === "es" ? {
    reportTitle: "Informe de insights",
    overview: "Resumen",
    insights: "Insights",
    evidence: "Evidencia",
    confirmed: "Confirmado",
    edited: "Editado",
    unreviewed: "Sin revisar",
    noInsights: "No hay insights aprobados para exportar.",
    confidenceExplanation: "La confianza es la certeza autoevaluada del modelo basada en los mensajes citados. No es una probabilidad calibrada ni una puntuacion de la relacion.",
    page: "Pagina",
    of: "de",
  } : {
    reportTitle: "Insights report",
    overview: "Overview",
    insights: "Insights",
    evidence: "Evidence",
    confirmed: "Confirmed",
    edited: "Edited",
    unreviewed: "Unreviewed",
    noInsights: "There are no approved insights to export.",
    confidenceExplanation: "Confidence is the model's self-assessed certainty based on cited messages. It is not a calibrated probability or relationship score.",
    page: "Page",
    of: "of",
  };
}
