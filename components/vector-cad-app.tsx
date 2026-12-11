"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Box, ChevronDown, ChevronUp, Crosshair, Download, Eraser, ExternalLink, FileImage, Layers3, Maximize2, MousePointer2, RotateCcw, Ruler, ScanLine, Settings2, Sparkles, Upload, WandSparkles, ZoomIn, ZoomOut } from "lucide-react";
import { useResizablePanel } from "@/components/hooks/use-resizable-panel";
import { useResizableVerticalPanel } from "@/components/hooks/use-resizable-vertical-panel";
import { useZoomPan } from "@/components/hooks/use-zoom-pan";
import { AdSideBox } from "@/components/ad-side-box";
import { SvgTo3DCadViewer } from "@/components/SvgTo3DCadViewer";
import { VetorCadBrandIcon } from "@/components/vetorcad-brand-icon";
import { isSupabaseConfigured, supabase } from "@/lib/supabase/client";
import { enhanceForCad } from "@/lib/image-processing/process";
import type { CadCleanMetrics } from "@/lib/image-processing/cad-clean";
import { isAiEnhanceQuality, type AiEnhanceMetrics } from "@/lib/image-processing/ai-enhance";
import { imageQualityAnalyzer, type ImageQualityAnalysis } from "@/lib/image-processing/image-quality-analyzer";
import { decodeTiffDataUrl, isTiffFile, processTiff, rasterToPngDataUrl, type TiffRaster } from "@/lib/image-processing/tiff";
import { renderPdfFirstPage } from "@/lib/document-processing/pdf";
import { detectText, type OcrDiagnostic } from "@/lib/text-detection/ocr";
import { type AiDetectedElement, type AiFeedback, type AiTextElement, type VectorCadAiAnalysis } from "@/lib/ai/vectorcad-ai";
import type { RecognizedDimension } from "@/lib/ai/dimension-recognition";
import type { LineIntelligenceMetrics } from "@/lib/vector/line-intelligence";
import type { CadProcessingBenchmark, CadProcessingWorkerResponse } from "@/lib/workers/protocols";
import { scaleDocument } from "@/lib/vectorize/contours";
import { calibrateScale, calibrationErrorMessage, constrainToAxis, formatScale, pixelDistance, type ScalePoint } from "@/lib/geometry/scale-calibration";
import { generateSvg } from "@/lib/exporters/svg";
import { countDxfEntities, generateDxf } from "@/lib/exporters/dxf";
import { routeDocumentGeometry } from "@/lib/exporters/export-entity-router";
import { exportImageToPdf, type PdfExportProgress, type PdfOrientation, type PdfPageSize } from "@/lib/exporters/pdf";
import { sanitizeSvg } from "@/lib/security/safe-svg";
import type { DetectedText, ImageQuality, LineProcessingMode, OutputMode, ProcessingSettings, Unit, VectorDocument, VectorMode, VectorSettings } from "@/types/vector";
import type { CadProjectData, EditorViewMode } from "@/types/project";

const MAX_FILE = 30 * 1024 * 1024;
const ACCEPTED = ["image/png", "image/jpeg", "image/webp", "image/tiff", "image/x-tiff", "application/pdf"];
const CONTROLS_MIN_WIDTH = 260;
const CAD_MIN_WIDTH = 260;
const PREVIEW_MIN_WIDTH = 300;
const RESIZER_TOTAL_WIDTH = 16;
const PREVIEW_DEFAULT_HEIGHT = 560;
const PREVIEW_MIN_HEIGHT = 260;
const defaultProcessing: ProcessingSettings = { brightness: 0, contrast: 125, threshold: 160, adaptiveThreshold: false, blurRadius: 1, morphologyRadius: 1, openingRadius: 0, minComponentArea: 8, invert: false, removeNoise: true, smooth: true, edgeDetect: false };
const defaultVector: VectorSettings = { mode: "logo", outputMode: "smooth", simplification: 1.8, minArea: 12, smoothIterations: 1, closePaths: true, joinDistance: 2, recognitionProfile: "default" };
const presets: Record<string, { processing: Partial<ProcessingSettings>; vector: Partial<VectorSettings> }> = {
  fidelity: { processing: { blurRadius: 0, morphologyRadius: 0, openingRadius: 0, minComponentArea: 2 }, vector: { outputMode: "smooth", simplification: .35, smoothIterations: 0, joinDistance: 1 } },
  cnc: { processing: { blurRadius: 1, morphologyRadius: 2, openingRadius: 0, minComponentArea: 20 }, vector: { outputMode: "cad", simplification: 2.5, smoothIterations: 1, joinDistance: 4, closePaths: true } },
  logo: { processing: { blurRadius: 2, morphologyRadius: 1, openingRadius: 1, minComponentArea: 12 }, vector: { outputMode: "smooth", simplification: 1.8, smoothIterations: 2, joinDistance: 3 } },
};

type UsageInfo = {
  plan: string;
  usage: number;
  usageLimit: number | null;
  export3d: number;
  export3dLimit: number | null;
};

type ViewMode = EditorViewMode;

function Internal3DOnlyView({ document, svg, fileName, unit, onBack }: { document: VectorDocument | null; svg: string; fileName: string; unit: Unit; onBack: () => void }) {
  const handleBack = () => {
    console.info("[3D INTERNAL VIEW]", { action: "return_to_editor" });
    onBack();
  };

  useEffect(() => {
    if (!document) return;
    console.info("[3D INTERNAL VIEW]", {
      pathsCount: document.paths.length,
      entitiesCount: document.entities?.length || 0,
      architectureCount: document.architectureEntities?.length || 0,
      topologyCount: document.topology?.length || 0,
    });
  }, [document]);

  return <main className="min-h-screen bg-[radial-gradient(circle_at_50%_-20%,#1d3428_0,#080c0b_42%)] text-[#e8efeb]">
    <header className="fixed inset-x-0 top-0 z-50 flex min-h-16 items-center justify-between gap-3 border-b border-[#26312c] bg-[#080c0b]/95 px-4 py-3 backdrop-blur md:px-7">
      <div className="flex items-center gap-3"><VetorCadBrandIcon size={36} /><div><div className="text-sm font-black tracking-[.12em]">VetorCAD</div><div className="text-[9px] tracking-[.28em] text-[#7e9187]">Visualização 3D</div></div></div>
      <button type="button" onClick={handleBack} className="flex items-center gap-2 rounded-lg border border-[#34413b] px-3 py-2 text-xs font-bold text-[#dce8e1] transition hover:border-[#b7f34a] hover:text-[#b7f34a]"><ArrowLeft size={14} /> Voltar ao Editor</button>
    </header>
    <section className="mx-auto max-w-[1600px] p-4 pt-24 md:p-7 md:pt-28">
      {document ? <SvgTo3DCadViewer document={document} svg={svg} fileName={fileName} unit={unit} /> : <div className="grid min-h-[300px] place-items-center rounded-2xl border border-[#26312c] bg-[#101613] text-sm text-[#dce8e1]">Vetorize uma imagem antes de abrir a visualização 3D.</div>}
    </section>
  </main>;
}

function Slider({ label, value, min, max, step = 1, onChange }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  return <label className="range-row text-xs text-[#aab8b1]"><span>{label}</span><b className="text-right text-[#e8efeb]">{value}</b><input type="range" min={min} max={max} step={step} value={value} onChange={e => onChange(+e.target.value)} /></label>;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="flex cursor-pointer items-center justify-between gap-3 text-xs text-[#bdc9c3]"><span>{label}</span><button type="button" aria-pressed={checked} onClick={() => onChange(!checked)} className={`h-5 w-9 rounded-full p-0.5 transition ${checked ? "bg-[#b7f34a]" : "bg-[#39443f]"}`}><span className={`block h-4 w-4 rounded-full bg-[#07100a] transition ${checked ? "translate-x-4" : ""}`} /></button></label>;
}

function download(name: string, body: string, type: string) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([body], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

function DiagnosticImage({ src, alt, className }: { src: string; alt: string; className: string }) {
  // These previews are in-memory data URLs; Next Image is not useful for this temporary diagnostic panel.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} />;
}

function aiTextKey(text: AiTextElement, index: number) {
  return `${index}:${text.value}:${Math.round(text.position.x)}:${Math.round(text.position.y)}`;
}

type VisionRegionPayload = {
  imageDataUrl: string;
  region: { x: number; y: number; width: number; height: number };
};

function createVisionRegions(canvas: HTMLCanvasElement, texts: DetectedText[]): VisionRegionPayload[] {
  const width = canvas.width;
  const height = canvas.height;
  const boxes = texts
    .filter((text) => (text.confidenceFinal ?? text.confidence) < 0.7 && text.width > 0 && text.height > 0)
    .slice(0, 6)
    .map((text) => ({ x: Math.max(0, text.x - 32), y: Math.max(0, text.y - 24), width: Math.min(width, text.width + 64), height: Math.min(height, text.height + 48) }));
  if (!boxes.length) {
    const halfWidth = Math.ceil(width / 2);
    const halfHeight = Math.ceil(height / 2);
    boxes.push(
      { x: 0, y: 0, width: halfWidth, height: halfHeight },
      { x: halfWidth, y: 0, width: width - halfWidth, height: halfHeight },
      { x: 0, y: halfHeight, width: halfWidth, height: height - halfHeight },
      { x: halfWidth, y: halfHeight, width: width - halfWidth, height: height - halfHeight },
    );
  }
  return boxes.filter((box) => box.width > 0 && box.height > 0).map((box) => {
    const crop = document.createElement("canvas");
    crop.width = Math.round(box.width);
    crop.height = Math.round(box.height);
    crop.getContext("2d")?.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, crop.width, crop.height);
    let imageDataUrl = crop.toDataURL("image/png");
    if (imageDataUrl.length > 14 * 1024 * 1024) {
      const scale = Math.min(1, 2800 / Math.max(crop.width, crop.height));
      const safeCrop = document.createElement("canvas");
      safeCrop.width = Math.max(1, Math.round(crop.width * scale));
      safeCrop.height = Math.max(1, Math.round(crop.height * scale));
      safeCrop.getContext("2d")?.drawImage(crop, 0, 0, safeCrop.width, safeCrop.height);
      imageDataUrl = safeCrop.toDataURL("image/png");
    }
    return { imageDataUrl, region: box };
  });
}

function aiElementColor(element: AiDetectedElement, threshold: number) {
  if (element.confidence < threshold || element.confidence < .5) return { border: "#ff5c57", text: "#ff8b87" };
  if (["EQUIPMENT", "INSTRUMENT", "VALVE", "PUMP", "MOTOR", "PANEL"].includes(element.type)) return { border: "#b7f34a", text: "#d7ff9b" };
  if (["SYMBOL", "CONNECTION", "POSSIBLE_DIMENSION"].includes(element.type)) return { border: "#ffd34d", text: "#ffe38a" };
  return { border: "#54a9ff", text: "#8cc7ff" };
}

function AiAnalysisOverlay({ elements, threshold, selectedIndex, onSelect }: { elements: AiDetectedElement[]; threshold: number; selectedIndex: number | null; onSelect: (index: number) => void }) {
  return <div className="pointer-events-none absolute inset-0 z-10">
    {elements.map((element, index) => {
      if (element.confidence < threshold) return null;
      const color = aiElementColor(element, threshold);
      return <button key={`${element.id}-${index}`} type="button" onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onSelect(index); }} className="pointer-events-auto absolute border-2 bg-transparent text-left transition hover:bg-white/10" style={{ left: `${element.boundingBox.x}px`, top: `${element.boundingBox.y}px`, width: `${Math.max(element.boundingBox.width, 8)}px`, height: `${Math.max(element.boundingBox.height, 8)}px`, borderColor: color.border, boxShadow: selectedIndex === index ? `0 0 0 2px ${color.border}` : undefined }} title={`${element.name} · ${element.type} · ${Math.round(element.confidence * 100)}%`}>
        <span className="absolute left-0 top-full mt-0.5 whitespace-nowrap rounded bg-[#07100a]/90 px-1 py-0.5 text-[8px] font-bold" style={{ color: color.text }}>{element.type} · {Math.round(element.confidence * 100)}% · {element.source}</span>
      </button>;
    })}
  </div>;
}

function CalibrationOverlay({ width, height, points, zoom, onPoint }: { width: number; height: number; points: ScalePoint[]; zoom: number; onPoint: (event: React.PointerEvent<HTMLDivElement>) => void }) {
  const radius = 6 / Math.max(zoom, 0.05);
  const stroke = 2 / Math.max(zoom, 0.05);
  return <div onPointerDown={onPoint} onWheel={event => event.stopPropagation()} className="absolute inset-0 z-30 cursor-crosshair" style={{ touchAction: "none" }} aria-label="Marque dois pontos para calibrar a escala">
    <svg viewBox={`0 0 ${width} ${height}`} className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
      {points.length === 2 && <line x1={points[0].x} y1={points[0].y} x2={points[1].x} y2={points[1].y} stroke="#ff8a3d" strokeWidth={stroke} strokeDasharray={`${stroke * 4} ${stroke * 3}`} />}
      {points.map((point, index) => <g key={index}><circle cx={point.x} cy={point.y} r={radius} fill="#ff8a3d33" stroke="#ff8a3d" strokeWidth={stroke} /><line x1={point.x - radius * 1.8} y1={point.y} x2={point.x + radius * 1.8} y2={point.y} stroke="#ff8a3d" strokeWidth={stroke / 2} /><line x1={point.x} y1={point.y - radius * 1.8} x2={point.x} y2={point.y + radius * 1.8} stroke="#ff8a3d" strokeWidth={stroke / 2} /></g>)}
    </svg>
  </div>;
}

function DimensionOverlay({ dimensions, threshold, selectedIndex, onSelect }: { dimensions: RecognizedDimension[]; threshold: number; selectedIndex: number | null; onSelect: (index: number) => void }) {
  return <div className="pointer-events-none absolute inset-0 z-10">
    {dimensions.map((dimension, index) => dimension.confidence >= threshold && <button key={dimension.id} type="button" onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onSelect(index); }} className="pointer-events-auto absolute border-2 border-[#ff8a3d] bg-[#ff8a3d]/10 text-left" style={{ left: `${dimension.boundingBox.x}px`, top: `${dimension.boundingBox.y}px`, width: `${Math.max(dimension.boundingBox.width, 12)}px`, height: `${Math.max(dimension.boundingBox.height, 10)}px`, boxShadow: selectedIndex === index ? "0 0 0 2px #ff8a3d" : undefined }} title={`${dimension.value} ${dimension.unit} · ${Math.round(dimension.confidence * 100)}%`}><span className="absolute left-0 top-full mt-0.5 whitespace-nowrap rounded bg-[#07100a]/90 px-1 py-0.5 text-[8px] font-bold text-[#ffb27d]">{dimension.value} {dimension.unit} · {dimension.orientation}</span></button>)}
  </div>;
}

function VectorInspectionOverlay({ doc, showContours, showLayers, onSelect }: { doc: VectorDocument | null; showContours: boolean; showLayers: boolean; onSelect: (path: VectorDocument["paths"][number], index: number) => void }) {
  if (!doc || !showContours) return null;
  const colors = { CONTOURS: "#b7f34a", DETAILS: "#54a9ff", GUIDES: "#ffd34d" } as const;
  return <svg viewBox={`0 0 ${doc.sourceWidth || doc.width} ${doc.sourceHeight || doc.height}`} className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
    {doc.paths.map((path, index) => {
      if (path.points.length < 2) return null;
      const d = path.points.map((point, pointIndex) => `${pointIndex ? "L" : "M"}${point.x} ${point.y}`).join(" ") + (path.closed ? " Z" : "");
      return <path key={`${path.layer}-${index}`} d={d} fill={path.closed ? `${colors[path.layer]}12` : "none"} stroke={showLayers ? colors[path.layer] : "#b7f34a"} strokeWidth={Math.max(0.8, (doc.sourceWidth || doc.width) / 900)} vectorEffect="non-scaling-stroke" className="pointer-events-auto cursor-pointer transition-opacity hover:opacity-70" onMouseEnter={() => onSelect(path, index)} onClick={() => onSelect(path, index)} />;
    })}
  </svg>;
}

export function VectorCadApp({ onUsageChange, initialData, onProjectChange, projectId, persistenceStatus = "saved", projectVersion = 0, savedProjectVersion = 0 }: { onUsageChange?: (usage: UsageInfo) => void; initialData?: CadProjectData | null; onProjectChange?: (data: CadProjectData) => void; projectId?: string | null; persistenceStatus?: "saved" | "saving" | "dirty" | "error"; projectVersion?: number; savedProjectVersion?: number }) {
  const [source, setSource] = useState<HTMLImageElement | null>(null);
  const [sourceRaster, setSourceRaster] = useState<TiffRaster | null>(null);
  const [sourceFormat, setSourceFormat] = useState<"raster" | "tiff" | "pdf">(initialData?.sourceFormat || "raster");
  const [sourceImageDataUrl, setSourceImageDataUrl] = useState(initialData?.sourceImageDataUrl || "");
  const [processedPreview, setProcessedPreview] = useState("");
  const [processedImage, setProcessedImage] = useState("");
  const [manualProcessedImage, setManualProcessedImage] = useState<HTMLImageElement | null>(null);
  const [aiEnhancedPreview, setAiEnhancedPreview] = useState("");
  const [sourceOriginalDataUrl, setSourceOriginalDataUrl] = useState(initialData?.sourceOriginalDataUrl || "");
  const [fileName, setFileName] = useState(initialData?.fileName || "");
  const [processing, setProcessing] = useState(initialData?.processing || defaultProcessing);
  const [imageQuality, setImageQuality] = useState<ImageQuality>(initialData?.imageQuality || "enhanced");
  const [tiffOptimizationEnabled, setTiffOptimizationEnabled] = useState(initialData?.tiffOptimizationEnabled ?? false);
  const [isVetorcadMinimized, setIsVetorcadMinimized] = useState(false);
  const [imageAnalysis, setImageAnalysis] = useState<ImageQualityAnalysis | null>(initialData?.imageAnalysis || null);
  const [lineProcessingMode, setLineProcessingMode] = useState<LineProcessingMode>(initialData?.lineProcessingMode || "manual");
  const [textDetectionEnabled, setTextDetectionEnabled] = useState(initialData?.textDetectionEnabled || false);
  const [detectedTexts, setDetectedTexts] = useState<DetectedText[]>(initialData?.textDetectionEnabled ? (initialData.detectedTexts || []) : []);
  const [textDetectionStatus, setTextDetectionStatus] = useState("");
  const [ocrDiagnostic, setOcrDiagnostic] = useState<OcrDiagnostic | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<VectorCadAiAnalysis | null>(initialData?.aiAnalysis || null);
  const [exportSmartTexts, setExportSmartTexts] = useState(initialData?.exportSmartTexts ?? true);
  const [aiFeedback, setAiFeedback] = useState<AiFeedback[]>(initialData?.aiFeedback || []);
  const [showAiOverlay, setShowAiOverlay] = useState(false);
  const [showPreviewContours, setShowPreviewContours] = useState(true);
  const [showPreviewLayers, setShowPreviewLayers] = useState(true);
  const [showPreviewTexts, setShowPreviewTexts] = useState(false);
  const [selectedPreviewPath, setSelectedPreviewPath] = useState<{ path: VectorDocument["paths"][number]; index: number } | null>(null);
  const [aiConfidenceThreshold, setAiConfidenceThreshold] = useState(0);
  const [selectedAiText, setSelectedAiText] = useState<number | null>(null);
  const [selectedAiElement, setSelectedAiElement] = useState<number | null>(null);
  const [selectedAiDimension, setSelectedAiDimension] = useState<number | null>(null);
  const [aiStatus, setAiStatus] = useState("");
  const [visionStatus, setVisionStatus] = useState<"idle" | "executed" | "fallback" | "skipped">("idle");
  const [aiRunning, setAiRunning] = useState(false);
  const [vector, setVector] = useState(initialData?.vector || defaultVector);
  const [doc, setDoc] = useState<VectorDocument | null>(initialData?.document || null);
  const [cleanupStats, setCleanupStats] = useState({ beforePaths: 0, afterPaths: 0, beforePoints: 0, afterPoints: 0, reductionPercent: 0 });
  const [cadCleanMetrics, setCadCleanMetrics] = useState<CadCleanMetrics>({ pixelsProcessed: 0, noiseRemoved: 0, contrastApplied: 0 });
  const [aiEnhanceMetrics, setAiEnhanceMetrics] = useState<AiEnhanceMetrics>({ originalWidth: 0, originalHeight: 0, finalWidth: 0, finalHeight: 0, scale: 1, processingMs: 0, noiseReduced: 0, contrastApplied: 0 });
  const [serverEnhancedDataUrl, setServerEnhancedDataUrl] = useState("");
  const [serverEnhancedImage, setServerEnhancedImage] = useState<HTMLImageElement | null>(null);
  const [serverEnhanceFailed, setServerEnhanceFailed] = useState(false);
  const [lineMetrics, setLineMetrics] = useState<LineIntelligenceMetrics>({ pathsReceived: 0, detected: 0, strong: 0, medium: 0, weak: 0, kept: 0, removed: 0, unified: 0, beforeSegments: 0, afterSegments: 0, improvementPercent: 0, reductionPercent: 0 });
  const [processingProgress, setProcessingProgress] = useState<{ percent: number; stage: string } | null>(null);
  const [processingBenchmark, setProcessingBenchmark] = useState<CadProcessingBenchmark | null>(null);
  const [unit, setUnit] = useState<Unit>(initialData?.unit || "mm");
  const [realWidth, setRealWidth] = useState(initialData?.realWidth || 100);
  const [realHeight, setRealHeight] = useState(initialData?.realHeight || 100);
  const [calibrating, setCalibrating] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<ScalePoint[]>([]);
  const [calibrationDistance, setCalibrationDistance] = useState("");
  const [calibrationError, setCalibrationError] = useState("");
  const [locked, setLocked] = useState(initialData?.locked ?? true);
  const [activeView, setActiveView] = useState<"original" | "processed" | "vector">(initialData?.activeView || "vector");
  const [dragging, setDragging] = useState(false);
  const [message, setMessage] = useState("Envie uma imagem para começar.");
  const [show3d, setShow3d] = useState(initialData?.editorMode === "cad3d");
  const [viewMode, setViewMode] = useState<ViewMode>(initialData?.viewMode || "editor");
  const [show3dOptions, setShow3dOptions] = useState(false);
  const [isEraserMode, setIsEraserMode] = useState(false);
  const [eraserSize, setEraserSize] = useState(20);
  const [usageInfo, setUsageInfo] = useState<UsageInfo | null>(null);
  const [upgradeModal, setUpgradeModal] = useState("");
  const [pdfExportOpen, setPdfExportOpen] = useState(false);
  const [pdfPageSize, setPdfPageSize] = useState<PdfPageSize>("A4");
  const [pdfOrientation, setPdfOrientation] = useState<PdfOrientation>("portrait");
  const [pdfExporting, setPdfExporting] = useState(false);
  const [pdfExportStage, setPdfExportStage] = useState<PdfExportProgress | null>(null);
  const hydrating = useRef(true);
  const skipLocalSave = useRef(true);
  const documentRevisionRef = useRef(initialData?.documentRevision || 0);
  const documentSnapshotRef = useRef<{
    paths: VectorDocument["paths"] | undefined;
    entities: VectorDocument["entities"] | undefined;
    architectureEntities: VectorDocument["architectureEntities"] | undefined;
    topology: VectorDocument["topology"] | undefined;
  } | null>(null);
  const originalCanvas = useRef<HTMLCanvasElement>(null), processedCanvas = useRef<HTMLCanvasElement>(null);
  const eraserDrawing = useRef(false);
  const eraserLastPoint = useRef<{ x: number; y: number } | null>(null);
  const processingWorker = useRef<Worker | null>(null);
  const processingRequestId = useRef<string | null>(null);
  const previewViewport = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const controlsSize = useRef(280), cadSize = useRef(270);
  const updateControlsSize = useCallback((size: number) => { controlsSize.current = size; }, []);
  const updateCadSize = useCallback((size: number) => { cadSize.current = size; }, []);
  const maxControlsWidth = useCallback(() => Math.max(CONTROLS_MIN_WIDTH, window.innerWidth - PREVIEW_MIN_WIDTH - cadSize.current - RESIZER_TOTAL_WIDTH), []);
  const maxCadWidth = useCallback(() => Math.max(CAD_MIN_WIDTH, window.innerWidth - PREVIEW_MIN_WIDTH - controlsSize.current - RESIZER_TOTAL_WIDTH), []);
  const maxPreviewHeight = useCallback(() => Math.max(PREVIEW_MIN_HEIGHT, window.innerHeight - 64 - 230), []);
  const panel = useResizablePanel({ initialSize: 280, minSize: CONTROLS_MIN_WIDTH, maxSize: maxControlsWidth, storageKey: "vectorcad-controls-width", edge: "left", onSizeChange: updateControlsSize });
  const cadPanel = useResizablePanel({ initialSize: 270, minSize: CAD_MIN_WIDTH, maxSize: maxCadWidth, storageKey: "vectorcad-cad-width", edge: "right", onSizeChange: updateCadSize });
  const verticalPanel = useResizableVerticalPanel({ initialSize: PREVIEW_DEFAULT_HEIGHT, minSize: PREVIEW_MIN_HEIGHT, maxSize: maxPreviewHeight, storageKey: "vectorcad-preview-height" });
  const viewer = useZoomPan("vectorcad-preview-zoom");

  const cancelCadProcessing = useCallback(() => {
    const worker = processingWorker.current;
    if (!worker) return;
    if (processingRequestId.current) worker.postMessage({ type: "CANCEL", requestId: processingRequestId.current });
    worker.terminate();
    processingWorker.current = null;
    processingRequestId.current = null;
    setProcessingProgress(null);
    setMessage("Processamento cancelado. O último documento válido foi preservado.");
  }, []);

  useEffect(() => {
    const saved = initialData;
    hydrating.current = true;
    skipLocalSave.current = true;
    const restore = () => {
    documentRevisionRef.current = saved?.documentRevision || 0;
    documentSnapshotRef.current = null;

    if (!saved?.sourceImageDataUrl) {
      setSource(null);
      setSourceRaster(null);
      setSourceFormat("raster");
      setSourceImageDataUrl(saved?.sourceImageDataUrl || "");
      setSourceOriginalDataUrl(saved?.sourceOriginalDataUrl || "");
      setProcessedImage(saved?.processedImageDataUrl || "");
      setFileName(saved?.fileName || "");
      setProcessing(saved?.processing || defaultProcessing);
      setImageQuality(saved?.imageQuality || "enhanced");
      setTiffOptimizationEnabled(saved?.tiffOptimizationEnabled ?? false);
      setImageAnalysis(saved?.imageAnalysis || null);
      setLineProcessingMode(saved?.lineProcessingMode || "manual");
      setTextDetectionEnabled(saved?.textDetectionEnabled || false);
      setDetectedTexts(saved?.textDetectionEnabled ? (saved.detectedTexts || []) : []);
      setAiAnalysis(saved?.aiAnalysis || null);
      setExportSmartTexts(saved?.exportSmartTexts ?? true);
      setAiFeedback(saved?.aiFeedback || []);
      setVector(saved?.vector || defaultVector);
      setDoc(saved?.document || null);
      setUnit(saved?.unit || "mm");
      setRealWidth(saved?.realWidth || 100);
      setRealHeight(saved?.realHeight || 100);
      setLocked(saved?.locked ?? true);
      setActiveView(saved?.activeView || "vector");
      setShow3d(saved?.editorMode === "cad3d");
      setViewMode(saved?.viewMode || "editor");
      hydrating.current = false;
      return;
      }

    setSourceImageDataUrl(saved.sourceImageDataUrl);
    setSourceOriginalDataUrl(saved.sourceOriginalDataUrl || "");
    setProcessedImage(saved.processedImageDataUrl || "");
    setSourceFormat(saved.sourceFormat || "raster");
    setSourceRaster(null);
    setFileName(saved.fileName || "");
    setProcessing(saved.processing || defaultProcessing);
    setImageQuality(saved.imageQuality || "enhanced");
    setTiffOptimizationEnabled(saved.tiffOptimizationEnabled ?? false);
    setImageAnalysis(saved.imageAnalysis || null);
    setLineProcessingMode(saved.lineProcessingMode || "manual");
    setTextDetectionEnabled(saved.textDetectionEnabled || false);
    setDetectedTexts(saved.textDetectionEnabled ? (saved.detectedTexts || []) : []);
    setAiAnalysis(saved.aiAnalysis || null);
    setExportSmartTexts(saved.exportSmartTexts ?? true);
    setAiFeedback(saved.aiFeedback || []);
    setVector(saved.vector || defaultVector);
    setDoc(saved.document || null);
    setUnit(saved.unit || "mm");
    setRealWidth(saved.realWidth || 100);
    setRealHeight(saved.realHeight || 100);
    setLocked(saved.locked ?? true);
    setActiveView(saved.activeView || "vector");
    setShow3d(saved.editorMode === "cad3d");
    setViewMode(saved.viewMode || "editor");

    if (saved.sourceFormat === "tiff" && !saved.sourceOriginalDataUrl) return;

    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      setSourceRaster(null);
      setSource(image);
      skipLocalSave.current = true;
      hydrating.current = false;
      setMessage("Projeto carregado. Você pode continuar a edição.");
    };
    image.onerror = () => {
      hydrating.current = false;
      setMessage("O projeto foi carregado, mas a imagem original não pôde ser restaurada.");
    };
    image.src = saved.sourceImageDataUrl;
    };
    const restoreTimer = window.setTimeout(restore, 0);
    return () => window.clearTimeout(restoreTimer);
  }, [initialData]);

  useEffect(() => {
    if (!processedImage) return;
    let cancelled = false;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      if (!cancelled) setManualProcessedImage(image);
    };
    image.onerror = () => {
      if (!cancelled) setManualProcessedImage(null);
    };
    image.src = processedImage;
    return () => { cancelled = true; };
  }, [processedImage]);

  useEffect(() => {
    const saved = initialData;
    if (!saved?.sourceImageDataUrl || saved.sourceFormat !== "tiff" || saved.sourceOriginalDataUrl) return;
    let cancelled = false;
    void decodeTiffDataUrl(saved.sourceImageDataUrl).then((raster) => {
      if (cancelled) return;
      setSource(null);
      setSourceRaster(raster);
      setSourceFormat("tiff");
      hydrating.current = false;
      setMessage("TIFF carregado nativamente. VocÃª pode continuar a ediÃ§Ã£o.");
    }).catch(() => {
      if (!cancelled) {
        hydrating.current = false;
        setMessage("O arquivo TIFF foi salvo, mas nÃ£o pÃ´de ser restaurado.");
      }
    });
    return () => { cancelled = true; };
  }, [initialData]);

  useEffect(() => {
    if (hydrating.current) return;
    const documentSnapshot = {
      paths: doc?.paths,
      entities: doc?.entities,
      architectureEntities: doc?.architectureEntities,
      topology: doc?.topology,
    };
    const previousDocumentSnapshot = documentSnapshotRef.current;
    if (previousDocumentSnapshot && (
      previousDocumentSnapshot.paths !== documentSnapshot.paths
      || previousDocumentSnapshot.entities !== documentSnapshot.entities
      || previousDocumentSnapshot.architectureEntities !== documentSnapshot.architectureEntities
      || previousDocumentSnapshot.topology !== documentSnapshot.topology
    )) {
      documentRevisionRef.current += 1;
    }
    documentSnapshotRef.current = documentSnapshot;
    const data: CadProjectData = {
      notes: "",
      editorMode: show3d ? "cad3d" : "cad2d",
      viewMode,
      schemaVersion: 1,
      documentRevision: documentRevisionRef.current,
      sourceImageDataUrl,
      sourceOriginalDataUrl: sourceFormat === "tiff" ? sourceOriginalDataUrl : undefined,
      processedImageDataUrl: processedImage || undefined,
      sourceFormat,
      fileName,
      processing,
      imageQuality,
      tiffOptimizationEnabled,
      imageAnalysis: imageAnalysis || undefined,
      lineProcessingMode,
      textDetectionEnabled,
      detectedTexts,
      aiAnalysis: aiAnalysis || undefined,
      exportSmartTexts,
      aiFeedback,
      vector,
      document: doc,
      unit,
      realWidth,
      realHeight,
      locked,
      activeView,
    };
    console.info("[EDITOR DOC CREATED]", {
      projectId: projectId || null,
      documentRevision: data.documentRevision || 0,
      pathsCount: data.document?.paths?.length || 0,
      entitiesCount: data.document?.entities?.length || 0,
      architectureCount: data.document?.architectureEntities?.length || 0,
      topologyCount: data.document?.topology?.length || 0,
    });
    if (skipLocalSave.current) skipLocalSave.current = false;
    if (onProjectChange) onProjectChange(data);
  }, [activeView, aiAnalysis, aiFeedback, detectedTexts, doc, exportSmartTexts, fileName, imageAnalysis, imageQuality, lineProcessingMode, locked, onProjectChange, processedImage, processing, projectId, realHeight, realWidth, show3d, sourceFormat, sourceImageDataUrl, sourceOriginalDataUrl, textDetectionEnabled, tiffOptimizationEnabled, unit, vector, viewMode]);

  useEffect(() => {
    if (persistenceStatus !== "dirty") return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "Você tem alterações não salvas.";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [persistenceStatus]);

  const consumeUsage = useCallback(async (action: "vectorize" | "export_svg" | "export_png" | "export3d" | "export_dxf") => {
    if (!isSupabaseConfigured || !supabase) return true;
    const { data } = await supabase.auth.getSession();
    if (!data.session) {
      setMessage("Faça login para usar o vetorcad.");
      return false;
    }

    const response = await fetch("/api/usage/consume", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${data.session.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action }),
    });
    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
      setMessage(payload.error || "Não foi possível validar seu plano.");
      if (response.status === 402) setUpgradeModal(payload.error || "Você atingiu o limite diário de 3 usos. Faça upgrade para continuar.");
      return false;
    }

    setUsageInfo(payload);
    onUsageChange?.(payload);
    return true;
  }, [onUsageChange]);

  const loadFile = useCallback(async (file?: File) => {
    if (!file) return;
    setAiAnalysis(null);
    setAiStatus("");
    if (file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf") {
      if (file.size > MAX_FILE) return setMessage("O arquivo PDF excede o limite de 30 MB.");
      const allowed = await consumeUsage("vectorize");
      if (!allowed) return;
      try {
        setManualProcessedImage(null);
        setProcessedImage("");
        const rendered = await renderPdfFirstPage(file, setMessage);
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
          const preview = new Image();
          preview.onload = () => resolve(preview);
          preview.onerror = () => reject(new Error("PDF_PREVIEW_FAILED"));
          preview.src = rendered.dataUrl;
        });
        setMessage("Preparando arquivo para CAD...");
        setSourceImageDataUrl(rendered.dataUrl);
        setSourceOriginalDataUrl("");
        setSourceFormat("pdf");
        setSourceRaster(null);
        setSource(image);
        setFileName(file.name);
        setRealHeight(Number((100 * rendered.height / rendered.width).toFixed(2)));
        setMessage("Processando primeira página do PDF...");
        return;
      } catch (error) {
        setMessage(error instanceof Error && error.message === "PDF_TOO_LARGE"
          ? "O arquivo PDF excede o limite de 30 MB."
          : "Não foi possível ler este PDF. Verifique se o arquivo está íntegro.");
        return;
      }
    }
    if (file && isTiffFile(file)) {
      if (!file || file.size > MAX_FILE) return setMessage("O arquivo excede o limite de 30 MB.");
      const allowed = await consumeUsage("vectorize");
      if (!allowed) return;
      try {
        setManualProcessedImage(null);
        setProcessedImage("");
        setMessage("Convertendo TIFF para um formato processável...");
        const processedTiff = await processTiff(await file.arrayBuffer(), { optimizeForVectorization: tiffOptimizationEnabled });
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error("TIFF_FILE_READ_FAILED"));
          reader.readAsDataURL(file);
        });
        const pngDataUrl = processedTiff.previewPng;
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
          const preview = new Image();
          preview.crossOrigin = "anonymous";
          preview.onload = () => resolve(preview);
          preview.onerror = () => reject(new Error("TIFF_PNG_PREVIEW_FAILED"));
          preview.src = pngDataUrl;
        });
        setSourceImageDataUrl(pngDataUrl);
        setSourceOriginalDataUrl(dataUrl);
        setSourceFormat("tiff");
        setSourceRaster(null);
        setSource(image);
        setFileName(file.name);
        setRealHeight(Number((100 * processedTiff.height / processedTiff.width).toFixed(2)));
        setMessage("TIFF convertido para PNG de alta qualidade. Ajuste o limiar para refinar os contornos.");
        return;
      } catch (error) {
        setMessage(error instanceof Error && error.message === "TIFF_BIGTIFF_UNSUPPORTED"
          ? "Este arquivo BigTIFF ainda não é suportado. Envie um TIFF padrão ou converta-o para PNG."
          : "Não foi possível processar este arquivo TIFF.");
      }
      return;
    }
    if (!file) return;
    if (!ACCEPTED.includes(file.type)) return setMessage("Formato inválido. Envie PDF, PNG, JPG, JPEG, WEBP, TIF ou TIFF.");
    if (file.size > MAX_FILE) return setMessage("O arquivo excede o limite de 30 MB.");
    const allowed = await consumeUsage("vectorize");
    if (!allowed) return;
    setManualProcessedImage(null);
    setProcessedImage("");
    const url = URL.createObjectURL(file), image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      const reader = new FileReader();
      reader.onload = () => setSourceImageDataUrl(String(reader.result || ""));
      reader.readAsDataURL(file!);
      setSourceFormat("raster"); setSourceOriginalDataUrl(""); setSourceRaster(null);
      setSource(image); setFileName(file.name); setRealHeight(Number((100 * image.height / image.width).toFixed(2))); setMessage("Imagem carregada. Ajuste o limiar para refinar os contornos."); URL.revokeObjectURL(url);
    };
    image.onerror = () => setMessage("Não foi possível processar essa imagem. Tente outro arquivo.");
    image.src = url;
  }, [consumeUsage, tiffOptimizationEnabled]);

  useEffect(() => {
    if (sourceFormat !== "tiff" || !sourceOriginalDataUrl) return;
    let cancelled = false;
    void decodeTiffDataUrl(sourceOriginalDataUrl, { optimizeForVectorization: tiffOptimizationEnabled }).then((raster) => {
      if (cancelled) return;
      setSource(null);
      setSourceRaster(raster);
      setSourceImageDataUrl(rasterToPngDataUrl(raster));
      setMessage(tiffOptimizationEnabled ? "Otimização TIFF aplicada com preservação de resolução e contornos." : "TIFF original restaurado.");
    }).catch(() => {
      if (!cancelled) setMessage("Não foi possível aplicar a otimização TIFF. O arquivo original foi preservado.");
    });
    return () => { cancelled = true; };
  }, [sourceFormat, sourceOriginalDataUrl, tiffOptimizationEnabled]);

  useEffect(() => {
    if (!isAiEnhanceQuality(imageQuality)) return;
    const imageDataUrl = sourceOriginalDataUrl || sourceImageDataUrl;
    if (!imageDataUrl) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setServerEnhancedDataUrl("");
      setServerEnhancedImage(null);
      setServerEnhanceFailed(false);
      setMessage("Analisando imagem no servidor...");
    });
    void (async () => {
      try {
        const sourceBlob = await fetch(imageDataUrl).then(response => response.blob());
        const form = new FormData();
        form.append("image", sourceBlob, fileName || "vectorcad-image");
        form.append("mode", imageQuality === "ai-enhance-4k" ? "4x" : imageQuality === "ai-enhance-2x" ? "2x" : "3x");
        setMessage("Melhorando resolução no servidor...");
        const { data: sessionData } = await supabase?.auth.getSession() || { data: { session: null } };
        if (!sessionData.session) throw new Error("AUTH_REQUIRED");
        const response = await fetch("/api/image/enhance", { method: "POST", headers: { Authorization: `Bearer ${sessionData.session.access_token}` }, body: form });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.imageDataUrl) throw new Error(result.error || "AI_ENHANCE_SERVER_FAILED");
        const enhancedImage = new Image();
        enhancedImage.crossOrigin = "anonymous";
        enhancedImage.onload = () => {
          if (cancelled) return;
          setServerEnhancedDataUrl(result.imageDataUrl);
          setServerEnhancedImage(enhancedImage);
          setAiEnhanceMetrics({ originalWidth: result.originalWidth, originalHeight: result.originalHeight, finalWidth: result.finalWidth, finalHeight: result.finalHeight, scale: Math.max(result.finalWidth / result.originalWidth, result.finalHeight / result.originalHeight), processingMs: result.processingMs || 0, noiseReduced: 0, contrastApplied: 0 });
          setMessage("Modelo melhorado. Aplicando limpeza e vetorização...");
        };
        enhancedImage.onerror = () => { throw new Error("AI_ENHANCE_PREVIEW_FAILED"); };
        enhancedImage.src = result.imageDataUrl;
      } catch {
        if (cancelled) return;
        setServerEnhanceFailed(true);
        setMessage("Não foi possível melhorar a imagem no servidor. A imagem original será usada.");
      }
    })();
    return () => { cancelled = true; };
  }, [fileName, imageQuality, sourceImageDataUrl, sourceOriginalDataUrl]);

  useEffect(() => {
    if (!source && !sourceRaster) return;
    const usingServerEnhance = isAiEnhanceQuality(imageQuality);
    if (usingServerEnhance && !serverEnhancedImage && !serverEnhanceFailed) return;
    const activeSource = manualProcessedImage || (usingServerEnhance && serverEnhancedImage ? serverEnhancedImage : source);
    const activeRaster = manualProcessedImage ? null : usingServerEnhance && serverEnhancedImage ? null : sourceRaster;
    if (!activeSource && !activeRaster) return;
    const sourceWidth = activeRaster?.width || activeSource?.width || 0;
    const sourceHeight = activeRaster?.height || activeSource?.height || 0;
    // Keep the existing limits for raster images and optimized TIFFs. PDFs get
    // the same higher working limit as optimized TIFFs so technical details
    // survive the raster-to-ImageData step without making the browser unbounded.
    const max = sourceFormat === "pdf" || sourceFormat === "tiff" && tiffOptimizationEnabled ? 1600 : 720;
    const scale = Math.min(1, max / Math.max(sourceWidth, sourceHeight));
    const w = Math.max(1, Math.round(sourceWidth * scale)), h = Math.max(1, Math.round(sourceHeight * scale));
    const oc = originalCanvas.current!, pc = processedCanvas.current!;
    oc.width = pc.width = w; oc.height = pc.height = h;
    const ctx = oc.getContext("2d", { willReadFrequently: true })!;
    ctx.clearRect(0, 0, w, h);
    if (activeRaster) {
      const rasterCanvas = document.createElement("canvas");
      rasterCanvas.width = activeRaster.width;
      rasterCanvas.height = activeRaster.height;
      const rasterContext = rasterCanvas.getContext("2d")!;
      const rasterImage = rasterContext.createImageData(activeRaster.width, activeRaster.height);
      rasterImage.data.set(activeRaster.data);
      rasterContext.putImageData(rasterImage, 0, 0);
      ctx.drawImage(rasterCanvas, 0, 0, w, h);
    } else if (activeSource) {
      ctx.drawImage(activeSource, 0, 0, w, h);
    }
    const sourceImage = ctx.getImageData(0, 0, w, h);
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const worker = new Worker(new URL("../lib/workers/cad-processing.worker.ts", import.meta.url), { type: "module" });
    processingWorker.current?.terminate();
    processingWorker.current = worker;
    processingRequestId.current = requestId;
    queueMicrotask(() => {
      if (processingWorker.current !== worker) return;
      setAiEnhancedPreview(serverEnhancedDataUrl);
      setProcessingProgress({ percent: 0, stage: "Preparando processamento" });
    });

    worker.onmessage = (event: MessageEvent<CadProcessingWorkerResponse>) => {
      const response = event.data;
      if (response.requestId !== requestId) return;
      if (response.type === "PROGRESS_UPDATE") {
        setProcessingProgress(response.progress);
        return;
      }
      if (response.type === "ERROR") {
        if (!response.cancelled) setMessage(`Não foi possível processar a imagem: ${response.error}`);
        setProcessingProgress(null);
        if (processingWorker.current === worker) processingWorker.current = null;
        if (processingRequestId.current === requestId) processingRequestId.current = null;
        worker.terminate();
        return;
      }

      const result = response.result;
      const processed = new ImageData(new Uint8ClampedArray(result.processedImage.data), result.processedImage.width, result.processedImage.height);
      pc.width = processed.width;
      pc.height = processed.height;
      pc.getContext("2d")!.putImageData(processed, 0, 0);
      setProcessedPreview(pc.toDataURL("image/png"));
      setCadCleanMetrics(result.cadCleanMetrics);
      setLineMetrics(result.lineMetrics);
      setCleanupStats(result.cleanupStats);
      setProcessingBenchmark(result.benchmark);
      setProcessingProgress(null);
      if (result.document) {
        setDoc(result.document);
        console.info("[vetorcad][geometry-recognition] completed", result.diagnostics.geometry);
        console.info("[vetorcad][architecture-recognition] completed", result.diagnostics.architecture);
        console.info("[vetorcad][architecture-topology] completed", result.diagnostics.topology);
        console.info("[vetorcad][bim-recognition] completed", result.diagnostics.bim);
        if (result.darkRatio > .55) setMessage("Foram detectadas muitas áreas escuras. Tente ajustar o threshold ou inverter as cores.");
        else if (result.darkRatio < .003) setMessage("A imagem tem pouco contraste. Tente aumentar o threshold.");
      } else {
        setMessage("Nenhuma linha foi detectada. O resultado anterior foi preservado; tente CAD Clean ou Ultra CAD Pro.");
      }
      if (processingWorker.current === worker) processingWorker.current = null;
      if (processingRequestId.current === requestId) processingRequestId.current = null;
      worker.terminate();
    };
    worker.onerror = () => {
      setProcessingProgress(null);
      setMessage("Não foi possível processar a imagem no Worker. O documento anterior foi preservado.");
      if (processingWorker.current === worker) processingWorker.current = null;
      if (processingRequestId.current === requestId) processingRequestId.current = null;
      worker.terminate();
    };
    const pixels = new Uint8ClampedArray(sourceImage.data);
    worker.postMessage({
      type: "START_PROCESS",
      requestId,
      payload: {
        image: { data: pixels.buffer, width: w, height: h },
        imageQuality: usingServerEnhance ? "enhanced" : imageQuality,
        processing,
        vector,
        detectedTexts,
        lineProcessingMode,
        project: { width: realWidth, height: realHeight, unit },
      },
    }, [pixels.buffer]);

    return () => {
      worker.postMessage({ type: "CANCEL", requestId });
      worker.terminate();
      if (processingWorker.current === worker) processingWorker.current = null;
      if (processingRequestId.current === requestId) processingRequestId.current = null;
    };

    /*
    if (!cleanup.document.paths.length) {
      setLineMetrics({ pathsReceived: detectedLines.length, detected: detectedLines.length, strong: 0, medium: 0, weak: detectedLines.length, kept: 0, removed: detectedLines.length, unified: 0, beforeSegments: 0, afterSegments: 0, improvementPercent: 0, reductionPercent: detectedLines.length ? 100 : 0 });
      setMessage("Nenhuma linha foi detectada. O resultado anterior foi preservado; tente CAD Clean ou Ultra CAD Pro.");
      return;
    }
    const recognizedGeometry = recognizeDocumentGeometry(cleanup.document, vector.recognitionProfile || "default");
    const skeleton = skeletonizeBitmap(bitmap, w, h);
    const recognizedArchitecture = recognizeDocumentArchitecture(recognizedGeometry.document, { skeleton });
    const projectScale = createProjectScale({ pixelWidth: w, pixelHeight: h, projectWidth: realWidth, projectHeight: realHeight, unit });
    const topology = createDocumentTopology(recognizedArchitecture.document, projectScale);
    // Persist every geometric layer in one canonical project coordinate system
    // before creating BIM projections from the architectural candidates.
    const canonicalDocument = scaleDocument(topology.document, realWidth, realHeight, unit);
    const bim = createDocumentBimModel(canonicalDocument);
    cleanup.document = bim.document;
    console.info("[vetorcad][geometry-recognition] completed", recognizedGeometry.diagnostics);
    console.info("[vetorcad][architecture-recognition] completed", recognizedArchitecture.diagnostics);
    console.info("[vetorcad][architecture-topology] completed", { nodes: topology.graph.nodes.length, connections: topology.graph.connections.length, openings: topology.graph.openings.length });
    console.info("[vetorcad][bim-recognition] completed", { walls: bim.bimModel.walls.length, doors: bim.bimModel.doors.length, windows: bim.bimModel.windows.length, spaces: bim.bimModel.spaces.length, unconfirmed: bim.bimModel.unconfirmedCandidateIds.length });
    setLineMetrics(lineIntelligenceEngine.metrics(detectedLines, intelligentPaths, lineSelection.unified));
    setCleanupStats({ beforePaths: cleanup.beforePaths, afterPaths: cleanup.afterPaths, beforePoints: cleanup.beforePoints, afterPoints: cleanup.afterPoints, reductionPercent: cleanup.reductionPercent });
    setDoc(cleanup.document);
    if (result.darkRatio > .55) setMessage("Foram detectadas muitas áreas escuras. Tente ajustar o threshold ou inverter as cores.");
    else if (result.darkRatio < .003) setMessage("A imagem tem pouco contraste. Tente aumentar o threshold.");
    */
  }, [detectedTexts, imageQuality, lineProcessingMode, manualProcessedImage, processing, realHeight, realWidth, serverEnhanceFailed, serverEnhancedDataUrl, serverEnhancedImage, source, sourceFormat, sourceRaster, tiffOptimizationEnabled, unit, vector]);

  useEffect(() => {
    if (!source && !sourceRaster) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const canvas = originalCanvas.current;
      const context = canvas?.getContext("2d", { willReadFrequently: true });
      if (!context || !canvas?.width || !canvas.height) return;
      const analysis = imageQualityAnalyzer.analyze(context.getImageData(0, 0, canvas.width, canvas.height));
      if (!cancelled) setImageAnalysis(analysis);
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [source, sourceImageDataUrl, sourceOriginalDataUrl, sourceRaster]);

  useEffect(() => {
    if (!textDetectionEnabled) {
      return;
    }
    const canvas = originalCanvas.current;
    if (!canvas || !canvas.width || !canvas.height) return;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    let cancelled = false;
    setTextDetectionStatus("Analisando textos...");
    const original = context.getImageData(0, 0, canvas.width, canvas.height);
    const enhanced = enhanceForCad(original, "ultra-pro");
    void detectText(enhanced, original).then((result) => {
      if (cancelled) return;
      setDetectedTexts(result.texts);
      setOcrDiagnostic(result.diagnostic);
      setTextDetectionStatus(`Regiões analisadas: ${result.regionsAnalyzed} · Textos encontrados: ${result.texts.length}`);
    }).catch(() => {
      if (cancelled) return;
      setDetectedTexts([]);
      setTextDetectionStatus("Não foi possível analisar os textos desta imagem.");
    });
    return () => { cancelled = true; };
  }, [imageQuality, source, sourceRaster, textDetectionEnabled]);

  const finalDoc = doc ? scaleDocument(doc, realWidth, realHeight, unit) : null;
  const svg = finalDoc ? generateSvg(finalDoc) : "";
  const safeSvg = useMemo(() => (svg ? sanitizeSvg(svg).svg : ""), [svg]);
  const isPersistedVersion = Boolean(projectId) && persistenceStatus === "saved" && projectVersion === savedProjectVersion;
  const canOpenStandalone3d = Boolean(finalDoc) && isPersistedVersion;
  const standalone3dBlockedMessage = persistenceStatus === "saving"
    ? "Estamos salvando seu projeto. Aguarde alguns segundos."
    : "Salve o projeto antes de abrir o visualizador 3D";
  const sourceWidth = sourceRaster?.width || source?.width || 0;
  const sourceHeight = sourceRaster?.height || source?.height || 0;
  const hasSource = Boolean(source || sourceRaster);
  const updateWidth = (v: number) => { setRealWidth(v); if (locked && sourceWidth && sourceHeight) setRealHeight(Number((v * sourceHeight / sourceWidth).toFixed(2))); };
  const calibrationWidth = doc?.sourceWidth || 0;
  const calibrationHeight = doc?.sourceHeight || 0;
  const unitsPerPixel = calibrationWidth ? realWidth / calibrationWidth : 0;
  const startCalibration = () => {
    if (!doc || unit === "px") return;
    setCalibrating(true);
    setCalibrationPoints([]);
    setCalibrationDistance("");
    setCalibrationError("");
    setMessage("Calibração: clique no primeiro ponto da medida conhecida. Segure Shift para travar na horizontal/vertical.");
  };
  const cancelCalibration = () => { setCalibrating(false); setCalibrationPoints([]); setCalibrationError(""); };
  const handleCalibrationPoint = (event: React.PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height || !calibrationWidth || !calibrationHeight) return;
    const raw = {
      x: Math.min(calibrationWidth, Math.max(0, (event.clientX - rect.left) / rect.width * calibrationWidth)),
      y: Math.min(calibrationHeight, Math.max(0, (event.clientY - rect.top) / rect.height * calibrationHeight)),
    };
    setCalibrationError("");
    setCalibrationPoints(previous => {
      if (previous.length === 1) return [previous[0], event.shiftKey ? constrainToAxis(previous[0], raw) : raw];
      return [raw];
    });
  };
  const applyCalibration = () => {
    if (calibrationPoints.length !== 2) return;
    const distance = Number(calibrationDistance.replace(",", "."));
    const result = calibrateScale({ pointA: calibrationPoints[0], pointB: calibrationPoints[1], realDistance: distance, sourceWidth: calibrationWidth, sourceHeight: calibrationHeight });
    if (!result.ok) { setCalibrationError(calibrationErrorMessage(result.error)); return; }
    setRealWidth(result.value.realWidth);
    setRealHeight(result.value.realHeight);
    setCalibrating(false);
    setCalibrationPoints([]);
    setMessage(`Escala calibrada: ${formatScale(result.value.unitsPerPixel, unit)} · desenho com ${result.value.realWidth} × ${result.value.realHeight} ${unit}.`);
  };
  const updateHeight = (v: number) => { setRealHeight(v); if (locked && sourceWidth && sourceHeight) setRealWidth(Number((v * sourceWidth / sourceHeight).toFixed(2))); };
  const getCanvasPoint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (canvas.width / Math.max(rect.width, 1)),
      y: (event.clientY - rect.top) * (canvas.height / Math.max(rect.height, 1)),
    };
  };
  const handleEraserPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isEraserMode || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    eraserDrawing.current = true;
    eraserLastPoint.current = null;
    handleEraserPointerMove(event);
  };
  const handleEraserPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isEraserMode || !eraserDrawing.current) return;
    const point = getCanvasPoint(event);
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    context.save();
    // The processed canvas uses a white background for reliable thresholding.
    // Painting white avoids transparent pixels being interpreted as dark geometry.
    context.globalCompositeOperation = "source-over";
    context.strokeStyle = "#ffffff";
    context.lineWidth = eraserSize;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    if (eraserLastPoint.current) {
      context.moveTo(eraserLastPoint.current.x, eraserLastPoint.current.y);
      context.lineTo(point.x, point.y);
    } else {
      context.moveTo(point.x, point.y);
      context.lineTo(point.x + 0.01, point.y + 0.01);
    }
    context.stroke();
    context.restore();
    eraserLastPoint.current = point;
  };
  const handleEraserPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!eraserDrawing.current) return;
    eraserDrawing.current = false;
    eraserLastPoint.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const dataUrl = event.currentTarget.toDataURL("image/png");
    setProcessedImage(dataUrl);
    setProcessedPreview(dataUrl);
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => setManualProcessedImage(image);
    image.src = dataUrl;
    setMessage("Área apagada. A vetorização foi atualizada com a imagem tratada.");
  };
  const handleEraserPointerLeave = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) handleEraserPointerUp(event);
  };
  const exportFile = async (kind: "svg" | "dxf") => {
    if (!finalDoc) return setMessage("Envie e vetorize uma imagem antes de exportar.");
    if (kind === "dxf") {
      const allowed = await consumeUsage("export_dxf");
      if (!allowed) return;
    } else {
      const allowed = await consumeUsage("export_svg");
      if (!allowed) return;
    }
    if (kind === "dxf" && countDxfEntities(finalDoc) === 0) return setMessage("Nenhum contorno CAD válido foi detectado. Ajuste o threshold ou reduza o fragmento mínimo.");
    const smartTexts = kind === "dxf" && exportSmartTexts ? (aiAnalysis?.texts || []) : [];
    const exportGeometry = routeDocumentGeometry(finalDoc);
    const nativeEntityCount = exportGeometry.filter(item => item.kind === "entity").length;
    console.info("[vetorcad][export] geometry route", { format: kind, nativeEntityCount, legacyPathCount: exportGeometry.length - nativeEntityCount, pathCount: finalDoc.paths.length });
    download(`${fileName.replace(/\.[^.]+$/, "") || "vectorcad"}.${kind}`, kind === "svg" ? svg : generateDxf(finalDoc, smartTexts), kind === "svg" ? "image/svg+xml" : "application/dxf");
    setMessage(kind === "dxf" ? "DXF gerado com enquadramento automático. Ao abrir no CAD, o desenho deve aparecer imediatamente." : "Arquivo SVG gerado com sucesso.");
  };
  const exportPng = async () => {
    const c = processedCanvas.current; if (!c) return;
    const allowed = await consumeUsage("export_png");
    if (!allowed) return;
    const a = document.createElement("a"); a.href = c.toDataURL("image/png"); a.download = "vectorcad-preview.png"; a.click();
  };
  const handleDownloadImage = () => {
    const imageDataUrl = aiEnhancedPreview || processedImage || processedPreview;
    if (!imageDataUrl) {
      setMessage("Processe uma imagem antes de baixar a imagem tratada.");
      return;
    }
    const link = document.createElement("a");
    link.href = imageDataUrl;
    link.download = "vetorcad-imagem-melhorada.png";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setMessage("Imagem tratada baixada com sucesso.");
  };
  const handleExportPdf = async () => {
    const improvedImage = aiEnhancedPreview;
    const processedImageSource = processedPreview || processedImage;
    const originalImage = sourceOriginalDataUrl || sourceImageDataUrl;
    const pdfSource = improvedImage || processedImageSource || originalImage;
    if (!pdfSource) {
      setMessage("Processe uma imagem antes de exportar para PDF.");
      return;
    }
    setPdfExporting(true);
    setPdfExportStage("preparing");
    setMessage("Preparando imagem...");
    try {
      const progress = (stage: PdfExportProgress) => {
        setPdfExportStage(stage);
        setMessage(stage === "preparing" ? "Preparando imagem..." : stage === "creating" ? "Criando PDF..." : "Finalizando arquivo...");
      };
      // PDF is a raster export: always use the selected visual source, never
      // the generated CAD geometry or its SVG representation.
      const blob = await exportImageToPdf(pdfSource, { pageSize: pdfPageSize, orientation: pdfOrientation }, progress);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "vetorcad-export.pdf";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setPdfExportOpen(false);
      setMessage("PDF exportado com sucesso.");
    } catch (error) {
      console.error("[vetorcad][export] pdf failed", { message: error instanceof Error ? error.message : "unknown_error" });
      setMessage("Não foi possível gerar o PDF. Tente novamente com a imagem processada disponível.");
    } finally {
      setPdfExporting(false);
      setPdfExportStage(null);
    }
  };
  const generate3d = async () => {
    if (!finalDoc || !svg) return setMessage("Vetorize uma imagem antes de gerar o modelo 3D.");
    const allowed = await consumeUsage("export3d");
    if (!allowed) return;
    setShow3d(true);
    setViewMode("split-3d");
    setMessage("Modelo 3D CAD pronto para preview. Ajuste a altura e exporte STL ou GLB.");
  };
  const analyzeWithAi = async () => {
    const image = processedCanvas.current;
    if (!image || !doc) {
      setAiStatus("Carregue e vetorize uma imagem antes da análise.");
      return;
    }
    const context = image.getContext("2d", { willReadFrequently: true });
    if (!context) {
      setAiStatus("Não foi possível preparar a imagem para a análise.");
      return;
    }
    setAiRunning(true);
    setAiStatus("Analisando o projeto...");
    try {
      if (!supabase) throw new Error("SUPABASE_NOT_CONFIGURED");
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) throw new Error("SESSION_MISSING");
      const averageOcrConfidence = detectedTexts.length ? detectedTexts.reduce((sum, text) => sum + (text.confidenceFinal ?? text.confidence), 0) / detectedTexts.length : 0;
      const visionRegions = !detectedTexts.length || averageOcrConfidence < 0.7 ? createVisionRegions(image, detectedTexts) : [];
      console.info("[vetorcad][analysis] regiões enviadas", { count: visionRegions.length, bounds: visionRegions.map(region => region.region) });
      const response = await fetch("/api/ai/vision", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionData.session.access_token}` },
        body: JSON.stringify({
          imageDataUrl: visionRegions[0]?.imageDataUrl || image.toDataURL("image/png"),
          regions: visionRegions,
          ocrTexts: detectedTexts,
          vectors: doc,
          dimensions: { width: realWidth, height: realHeight, unit },
          context: { editorMode: show3d ? "cad3d" : "cad2d", fileName, sourceFormat, imageQuality },
        }),
      });
      const payload = await response.json().catch(() => null) as { analysis?: VectorCadAiAnalysis; vision?: { status?: string; reason?: string }; error?: string } | null;
      if (!response.ok || !payload?.analysis) throw new Error(payload?.error || "AI_ANALYSIS_FAILED");
      const analysis = payload.analysis;
      setAiAnalysis(analysis);
      setSelectedAiText(null);
      setSelectedAiElement(null);
      setVisionStatus(payload.vision?.status === "executed" ? "executed" : payload.vision?.status === "fallback" ? "fallback" : "skipped");
      const visionStatus = payload.vision?.status === "executed" ? "OCR + análise visual" : payload.vision?.status === "fallback" ? "OCR local (análise visual indisponível)" : "OCR local (confiança suficiente)";
      setAiStatus(`${visionStatus} · ${analysis.elements.length} elementos encontrados · ${analysis.texts.length} textos consolidados`);
    } catch (error) {
      console.warn("[vetorcad][analysis] análise não concluída", { reason: error instanceof Error ? error.message : "AI_UNKNOWN_ERROR" });
      setVisionStatus("idle");
      setAiStatus("Não foi possível concluir a análise do projeto.");
    } finally {
      setAiRunning(false);
    }
  };
  const setAiTextFeedback = (status: AiFeedback["status"]) => {
    if (selectedAiText === null || !aiAnalysis?.texts[selectedAiText]) return;
    const text = aiAnalysis.texts[selectedAiText];
    const feedback: AiFeedback = { elementKey: aiTextKey(text, selectedAiText), status, createdAt: new Date().toISOString() };
    setAiFeedback(current => [...current.filter(item => item.elementKey !== feedback.elementKey), feedback]);
  };
  const setAiElementFeedback = (status: AiFeedback["status"]) => {
    if (selectedAiElement === null || !aiAnalysis?.elements?.[selectedAiElement]) return;
    const element = aiAnalysis.elements[selectedAiElement];
    const feedback: AiFeedback = { elementKey: `ai-element:${element.id}`, status, createdAt: new Date().toISOString() };
    setAiFeedback(current => [...current.filter(item => item.elementKey !== feedback.elementKey), feedback]);
  };
  const pathCount = doc?.paths.length || 0, pointCount = doc?.paths.reduce((n, p) => n + p.points.length, 0) || 0;
  if (viewMode === "fullscreen-3d") {
    return <Internal3DOnlyView document={finalDoc} svg={safeSvg} fileName={fileName} unit={unit} onBack={() => setViewMode("editor")} />;
  }

  return <main className="min-h-screen bg-[radial-gradient(circle_at_50%_-20%,#1d3428_0,#080c0b_42%)]">
    <header className="flex h-16 items-center justify-between border-b border-[#26312c] px-4 md:px-7">
      <div className="flex items-center gap-3"><VetorCadBrandIcon size={36} /><div><div className="text-sm font-black tracking-[.12em]">VetorCAD</div><div className="text-[9px] tracking-[.28em] text-[#7e9187]">Converter</div></div></div>
      <div className="hidden items-center gap-2 text-xs text-[#91a097] md:flex"><span className="h-2 w-2 rounded-full bg-[#b7f34a]" /> {usageInfo ? `Plano ${usageInfo.plan.toUpperCase()} · ${usageInfo.usageLimit === null ? "uso ilimitado" : `${usageInfo.usage}/${usageInfo.usageLimit} usos hoje`}` : "Motor vetorial pronto"}</div>
      <button onClick={() => input.current?.click()} className="flex items-center gap-2 rounded-lg border border-[#3c4b44] px-3 py-2 text-xs font-bold hover:bg-[#18201c]"><Upload size={14} /> Novo arquivo</button>
    </header>

    {show3d && <div className="border-b border-[#26312c] bg-[#0d1210] px-4 py-2 text-right md:px-7"><button type="button" onClick={() => setViewMode("fullscreen-3d")} className="inline-flex items-center gap-2 rounded-lg border border-[#b7f34a]/60 bg-[#182019] px-3 py-2 text-xs font-black text-[#b7f34a]"><Box size={14} /> Visualização 3D interna</button></div>}

    {!hasSource && <section className="mx-auto max-w-6xl px-5 pb-20 pt-16 text-center md:pt-24">
      <div className="mx-auto mb-5 flex w-fit items-center gap-2 rounded-full border border-[#3d513e] bg-[#162219] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[.18em] text-[#b7f34a]"><Sparkles size={12} /> Raster para CAD editável</div>
      <h1 className="mx-auto max-w-3xl text-4xl font-black tracking-[-.045em] text-white md:text-6xl">Transforme imagens e PDFs técnicos em <span className="text-[#b7f34a]">vetores para CAD</span></h1>
      <p className="mx-auto mt-5 max-w-2xl text-sm leading-7 text-[#9faca6] md:text-base">Converta PNG, JPG, WEBP, TIFF e PDF em SVG e DXF editável para AutoCAD, corte laser, CNC e projetos técnicos.</p>
      <div className="mx-auto mt-10 grid max-w-[1400px] items-center gap-6 min-[1320px]:[grid-template-columns:160px_minmax(0,1fr)_160px] 2xl:[grid-template-columns:188px_minmax(0,1fr)_188px] 2xl:gap-8">
        <AdSideBox direction="up" size="large" />
        <div onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); setDragging(false); loadFile(e.dataTransfer.files[0]); }} onClick={() => input.current?.click()} className={`min-w-0 cursor-pointer rounded-2xl border border-dashed p-12 transition md:p-16 ${dragging ? "border-[#b7f34a] bg-[#17251a]" : "border-[#425148] bg-[#111714]/80 hover:border-[#829b83]"}`}>
          <div className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-[#b7f34a] text-[#08110b]"><Upload size={26} /></div><h2 className="mt-5 text-lg font-bold">Arraste sua imagem ou PDF técnico para cá</h2><p className="mt-2 text-xs text-[#829087]">PNG, JPG, JPEG, WEBP, TIF, TIFF ou PDF · Máximo 30 MB</p><button className="mt-6 rounded-lg bg-white px-5 py-2.5 text-xs font-black text-[#101512]">Enviar imagem ou PDF técnico</button>
        </div>
        <AdSideBox direction="down" size="large" />
      </div>
      <div className="mx-auto mt-8 grid max-w-3xl grid-cols-3 gap-3 text-left"><Feature icon={<ScanLine />} title="Contornos reais" text="Polilinhas editáveis" /><Feature icon={<Crosshair />} title="Escala precisa" text="mm, cm ou pixels" /><Feature icon={<Layers3 />} title="Layers CAD" text="Contours e Details" /></div>
    </section>}

    {hasSource && <section className="workspace-layout" style={{ "--controls-width": `${panel.size}px`, "--cad-width": `${cadPanel.size}px` } as React.CSSProperties}>
      <aside className="controls-panel border-r border-[#26312c] bg-[#0d1210] p-4">
        <Section title="Pré-processamento" icon={<WandSparkles size={14} />}>
          <label className="text-[10px] uppercase tracking-wider text-[#77867e]">Qualidade da imagem</label>
          <select value={imageQuality} onChange={e => setImageQuality(e.target.value as ImageQuality)} className="w-full text-xs" title="Escolha entre preservar a imagem ou reforçar linhas técnicas para vetorização.">
            <option value="original">Original</option>
            <option value="enhanced">Melhorada</option>
            <option value="ultra">Ultra CAD</option>
            <option value="ultra-pro">Ultra CAD Pro</option>
            <option value="cad-clean">CAD Clean Image</option>
            <option value="ai-enhance-2x">Melhoria rápida 2x</option>
            <option value="ai-enhance-3k">Melhoria 3K</option>
            <option value="ai-enhance-4k">Melhoria 4K</option>
          </select>
          <label className="mt-3 flex cursor-pointer items-center justify-between gap-3 rounded-md border border-[#33433a] bg-[#111914] px-2 py-2 text-[10px] text-[#bdc9c3]" title="Mantém a resolução do TIFF e reforça nitidez, arestas e contornos para a vetorização.">
            <span>(arquivo TIFF)</span>
            <input type="checkbox" checked={tiffOptimizationEnabled} onChange={e => setTiffOptimizationEnabled(e.target.checked)} className="h-4 w-4 accent-[#b7f34a]" />
          </label>
          {sourceFormat !== "tiff" && <p className="mt-1 text-[9px] leading-4 text-[#829087]">Disponível para arquivos TIFF/TIF.</p>}
          {imageAnalysis && <div className="mt-3 rounded-lg border border-[#33433a] bg-[#111914] p-2 text-[10px] text-[#aab8b0]">
            <p className="font-bold text-[#b7f34a]">Análise de imagem</p>
            <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 leading-4">
              <span>Qualidade: <b className="text-[#e8efeb]">{imageAnalysis.qualityScore}%</b></span>
              <span>Resolução: {imageAnalysis.resolutionScore < 40 ? "Baixa" : imageAnalysis.resolutionScore < 70 ? "Média" : "Alta"}</span>
              <span>Ruído: {imageAnalysis.noiseLevel}</span>
              <span>Contraste: {imageAnalysis.contrastLevel}</span>
              <span>Nitidez: {imageAnalysis.sharpnessLevel}</span>
              <span>Confiança: {imageAnalysis.confidence}%</span>
            </div>
            <p className="mt-2 text-[#829087]">Recomendação: <b className="text-[#b7f34a]">{({ original: "Original", enhanced: "Melhorada", ultra: "Ultra CAD", "ultra-pro": "Ultra CAD Pro", "cad-clean": "CAD Clean Image", "ai-enhance-2x": "Melhoria 2x", "ai-enhance-3k": "Melhoria 3K", "ai-enhance-4k": "Melhoria 4K" } as Record<ImageQuality, string>)[imageAnalysis.recommendedMode]}</b></p>
            <button type="button" onClick={() => { setImageQuality(imageAnalysis.recommendedMode); setMessage("Otimização recomendada aplicada."); }} className="mt-2 w-full rounded-md border border-[#b7f34a] px-2 py-1.5 font-bold text-[#b7f34a] hover:bg-[#b7f34a]/10">Aplicar otimização recomendada</button>
          </div>}
          {isAiEnhanceQuality(imageQuality) && <div className="mt-3 rounded-lg border border-[#33433a] bg-[#111914] p-2 text-[10px] text-[#aab8b0]">
            <p className="font-bold text-[#b7f34a]">Melhoria de imagem {imageQuality === "ai-enhance-4k" ? "4K" : imageQuality === "ai-enhance-2x" ? "rápida 2x" : "3K"}</p>
            <p className="mt-1 leading-4 text-[#829087]">Upscale CAD, contraste adaptativo e reforço de linhas técnicas. A imagem original não é alterada.</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <figure><figcaption className="mb-1 text-[#829087]">Antes</figcaption><DiagnosticImage src={sourceOriginalDataUrl || sourceImageDataUrl} alt="Imagem original antes da melhoria" className="h-24 w-full object-contain bg-white" /></figure>
              <figure><figcaption className="mb-1 text-[#829087]">Depois</figcaption><DiagnosticImage src={aiEnhancedPreview || processedPreview || sourceOriginalDataUrl || sourceImageDataUrl} alt="Imagem após a melhoria" className="h-24 w-full object-contain bg-white" /></figure>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 leading-4">
              <span>Resolução original: {aiEnhanceMetrics.originalWidth.toLocaleString("pt-BR")} × {aiEnhanceMetrics.originalHeight.toLocaleString("pt-BR")}</span>
              <span>Resolução final: {aiEnhanceMetrics.finalWidth.toLocaleString("pt-BR")} × {aiEnhanceMetrics.finalHeight.toLocaleString("pt-BR")}</span>
              <span>Melhoria aplicada: contraste + nitidez</span><span>Tempo: {aiEnhanceMetrics.processingMs} ms</span>
            </div>
          </div>}
          {imageQuality === "cad-clean" && <div className="mt-3 rounded-lg border border-[#33433a] bg-[#111914] p-2 text-[10px] text-[#aab8b0]">
            <p className="font-bold text-[#b7f34a]">Original vs CAD Clean Image</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <figure>
                <figcaption className="mb-1 text-[#829087]">Original</figcaption>
                <DiagnosticImage src={sourceOriginalDataUrl || sourceImageDataUrl} alt="Imagem original" className="h-24 w-full object-contain bg-white" />
              </figure>
              <figure>
                <figcaption className="mb-1 text-[#829087]">CAD Clean Image</figcaption>
                <DiagnosticImage src={processedPreview || sourceOriginalDataUrl || sourceImageDataUrl} alt="Imagem CAD Clean" className="h-24 w-full object-contain bg-white" />
              </figure>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 leading-4">
              <span>Pixels tratados: {cadCleanMetrics.pixelsProcessed.toLocaleString("pt-BR")}</span>
              <span>Ruído removido: {cadCleanMetrics.noiseRemoved.toLocaleString("pt-BR")}</span>
              <span>Contraste aplicado: {cadCleanMetrics.contrastApplied.toFixed(1)}</span>
            </div>
          </div>}
          {processingProgress && <div className="mt-3 rounded-lg border border-[#526b4c] bg-[#111914] p-3 text-[10px] text-[#c5d2ca]">
            <div className="flex items-center justify-between gap-3"><span className="font-bold text-[#b7f34a]">{processingProgress.stage}</span><span>{processingProgress.percent}%</span></div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#26342c]"><div className="h-full bg-[#b7f34a] transition-[width] duration-300" style={{ width: `${processingProgress.percent}%` }} /></div>
            <button type="button" onClick={cancelCadProcessing} className="mt-2 text-[9px] font-bold text-[#ffb3ae] hover:text-[#ff6e66]">Cancelar processamento</button>
          </div>}
          {processingBenchmark && <details className="mt-3 rounded-lg border border-[#33433a] bg-[#111914] p-2 text-[10px] text-[#aab8b0]">
            <summary className="cursor-pointer font-bold text-[#b7f34a]">Benchmark interno do processamento</summary>
            <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1"><span>Tempo: {processingBenchmark.durationMs} ms</span><span>Imagem: {processingBenchmark.inputPixels.toLocaleString("pt-BR")} px</span><span>Memória estimada: {Math.round(processingBenchmark.estimatedWorkingMemoryBytes / 1024 / 1024)} MB</span><span>Paths: {processingBenchmark.paths}</span><span>Entidades: {processingBenchmark.entities}</span><span>Arquitetura: {processingBenchmark.architectureEntities}</span></div>
          </details>}
          <label className="mt-3 flex cursor-pointer items-center justify-between gap-3 text-xs text-[#bdc9c3]" title="Detecta letras e números para proteger essas regiões da vetorização.">
            <span>Reconhecimento inteligente</span>
            <input type="checkbox" checked={textDetectionEnabled} onChange={e => { setTextDetectionEnabled(e.target.checked); if (!e.target.checked) { setDetectedTexts([]); setOcrDiagnostic(null); } }} className="h-4 w-4 accent-[#b7f34a]" />
          </label>
          {textDetectionEnabled && <p className="mt-2 text-[10px] leading-4 text-[#829087]">{textDetectionStatus || "Detectar textos antes da vetorização."}</p>}
          {textDetectionEnabled && ocrDiagnostic && <details className="mt-3 rounded-lg border border-[#33433a] bg-[#111914] p-2 text-[10px] text-[#aab8b0]">
            <summary className="cursor-pointer font-bold text-[#b7f34a]">Diagnóstico visual do OCR</summary>
            <div className="mt-2 grid grid-cols-2 gap-2 leading-4">
              <span>Imagem OCR: {ocrDiagnostic.imageWidth} × {ocrDiagnostic.imageHeight}</span>
              <span>Componentes: {ocrDiagnostic.componentsFound}</span>
              <span>Regiões: {ocrDiagnostic.regionsCreated}</span>
              <span>Chamadas Tesseract: {ocrDiagnostic.tesseractCalls}</span>
              <span>Resultados brutos: {ocrDiagnostic.rawResults}</span>
              <span>Resultados aceitos: {ocrDiagnostic.acceptedResults}</span>
              <span>Variantes testadas: {ocrDiagnostic.variantsTested}</span>
              <span>Melhor variante: {ocrDiagnostic.bestVariant}</span>
              <span>Melhor confiança: {Math.round(ocrDiagnostic.bestConfidence * 100)}%</span>
              <span>Recorte médio: {ocrDiagnostic.averageCropWidth} × {ocrDiagnostic.averageCropHeight}</span>
            </div>
            <div className="mt-2 grid gap-2">
              <div className="rounded border border-[#33433a] bg-[#0b110d] p-2"><b className="text-[#b7f34a]">OCR direto · PSM {ocrDiagnostic.directOcr.psm}</b><div className="mt-1 whitespace-pre-wrap break-words text-[#e8efeb]">{ocrDiagnostic.directOcr.rawText || "(sem texto bruto)"}</div><div className="mt-1 text-[#829087]">Confiança: {Math.round(ocrDiagnostic.directOcr.confidence * 100)}%</div></div>
              <div className="rounded border border-[#33433a] bg-[#0b110d] p-2"><b className="text-[#b7f34a]">Worker Tesseract</b><div className="mt-1 text-[#aab8b0]">Criado: {ocrDiagnostic.worker.created ? "sim" : "não"} · Modelos: {ocrDiagnostic.worker.languages.join(", ")} · Versão: {ocrDiagnostic.worker.version}</div><div className="mt-1 text-[#829087]">Entrada: {ocrDiagnostic.inputStats.width} × {ocrDiagnostic.inputStats.height} · {ocrDiagnostic.inputStats.format} · não transparentes: {ocrDiagnostic.inputStats.nonTransparentPixels} · escuros: {ocrDiagnostic.inputStats.darkPixels}</div></div>
              <div className="rounded border border-[#33433a] bg-[#0b110d] p-2"><b className="text-[#b7f34a]">Teste interno: TESTE 123</b><div className="mt-1 space-y-1 text-[#e8efeb]">{ocrDiagnostic.syntheticOcr.map(result => <div key={result.language}><span className="text-[#829087]">{result.language}:</span> {result.rawText || "(sem texto bruto)"} <span className="text-[#829087]">· {Math.round(result.confidence * 100)}%</span></div>)}</div></div>
              <div className="grid grid-cols-3 gap-1"><figure><figcaption className="mb-1 text-[#829087]">Original</figcaption><DiagnosticImage src={ocrDiagnostic.originalImage} alt="Imagem original enviada ao OCR" className="h-24 w-full object-contain bg-white" /></figure><figure><figcaption className="mb-1 text-[#829087]">Grayscale</figcaption><DiagnosticImage src={ocrDiagnostic.grayscaleImage} alt="Imagem grayscale do OCR" className="h-24 w-full object-contain bg-white" /></figure><figure><figcaption className="mb-1 text-[#829087]">Threshold</figcaption><DiagnosticImage src={ocrDiagnostic.thresholdImage} alt="Imagem após threshold do OCR" className="h-24 w-full object-contain bg-white" /></figure></div>
              <figure><figcaption className="mb-1 text-[#829087]">Imagem binarizada</figcaption><DiagnosticImage src={ocrDiagnostic.binaryImage} alt="Imagem binarizada enviada ao OCR" className="max-h-32 w-full object-contain bg-white" /></figure>
              <figure><figcaption className="mb-1 text-[#829087]">Máscara e regiões candidatas</figcaption><DiagnosticImage src={ocrDiagnostic.regionMask} alt="Máscara de regiões candidatas do OCR" className="max-h-32 w-full object-contain bg-white" /></figure>
              {ocrDiagnostic.variantPreviews.length > 0 && <figure><figcaption className="mb-1 text-[#829087]">Variantes do primeiro recorte</figcaption><div className="grid grid-cols-5 gap-1">{ocrDiagnostic.variantPreviews.map(variant => <div key={variant.name}><DiagnosticImage src={variant.image} alt={`Variante ${variant.name}`} className="h-16 w-full object-contain bg-white" /><span className="block truncate text-center text-[8px]">{variant.name}</span></div>)}</div></figure>}
              {ocrDiagnostic.cropPreviews.length > 0 && <figure><figcaption className="mb-1 text-[#829087]">Recortes enviados ao Tesseract</figcaption><div className="grid grid-cols-4 gap-1">{ocrDiagnostic.cropPreviews.map((preview, index) => <DiagnosticImage key={`${preview.slice(-24)}-${index}`} src={preview} alt={`Recorte OCR ${index + 1}`} className="h-12 w-full object-contain bg-white" />)}</div></figure>}
              {ocrDiagnostic.rawAttempts.length > 0 && <div><figcaption className="mb-1 text-[#829087]">Retorno bruto de cada tentativa</figcaption><div className="max-h-52 space-y-1 overflow-auto">{ocrDiagnostic.rawAttempts.map((attempt, index) => <div key={`${attempt.variant}-${attempt.psm}-${index}`} className="rounded bg-[#0b110d] p-1.5"><div className="text-[#b7f34a]">{attempt.variant} · PSM {attempt.psm} · {attempt.originalWidth}×{attempt.originalHeight} → {attempt.resizedWidth}×{attempt.resizedHeight} · {Math.round(attempt.confidence * 100)}%</div><div className="whitespace-pre-wrap break-words text-[#e8efeb]">{attempt.rawText || "(vazio)"}</div></div>)}</div></div>}
            </div>
          </details>}
          <div className="mt-4 rounded-lg border border-[#33433a] bg-[#111914] p-3">
            <button type="button" onClick={() => setIsVetorcadMinimized(value => !value)} className="flex w-full items-center gap-2 text-left text-xs font-bold text-[#b7f34a]" aria-expanded={!isVetorcadMinimized} aria-controls="vetorcad-converter-panel">
              <Sparkles size={13} />
              <span>vetorcad Converter</span>
              {isVetorcadMinimized ? <ChevronDown size={14} className="ml-auto" /> : <ChevronUp size={14} className="ml-auto" />}
            </button>
            <div id="vetorcad-converter-panel" className={`overflow-hidden transition-all duration-300 ${isVetorcadMinimized ? "max-h-0 opacity-0" : "max-h-[1800px] opacity-100"}`}>
            <p className="mt-1 text-[10px] leading-4 text-[#829087]">{aiStatus || "Combine o OCR local com a análise inteligente do projeto."}</p>
            {aiAnalysis && <div className="mt-2 grid grid-cols-2 gap-1 text-[9px] text-[#aab8b0]"><span>OCR: <b className="text-[#b7f34a]">✓ executado</b></span><span>Análise visual: <b className={visionStatus === "executed" ? "text-[#b7f34a]" : "text-[#829087]"}>{visionStatus === "executed" ? "✓ executada" : visionStatus === "fallback" ? "fallback OCR" : "não acionada"}</b></span></div>}
            <button type="button" disabled={aiRunning} onClick={() => void analyzeWithAi()} className="mt-2 w-full rounded-md bg-[#b7f34a] px-2 py-2 text-[10px] font-black text-[#0c150e] disabled:cursor-wait disabled:opacity-60">{aiRunning ? "Analisando..." : "Executar análise Vision AI"}</button>
            <p className="mt-1 text-center text-[9px] text-[#829087]">OCR local → Vision AI por regiões → TextFusion</p>
            <div className="mt-3 rounded border border-[#29372f] bg-[#0b110d] p-2 text-[9px] text-[#aab8b0]">
              <div className="grid grid-cols-3 gap-1 text-center">
                <span><b className="block text-[#54a9ff]">{detectedTexts.length}</b>OCR encontrados</span>
                <span><b className="block text-[#b7f34a]">{visionStatus === "executed" ? "Sim" : "Não"}</b>análise visual</span>
                <span><b className="block text-[#e8efeb]">{aiAnalysis?.texts.length || 0}</b>resultado final</span>
              </div>
              {aiAnalysis && <div className="mt-2 grid grid-cols-3 gap-1 border-t border-[#29372f] pt-2 text-center">
                <span><b className="block text-[#e8efeb]">{aiAnalysis.texts.filter(text => text.type === "TITLE").length}</b>TITLE</span>
                <span><b className="block text-[#e8efeb]">{aiAnalysis.texts.filter(text => text.type === "LABEL" || text.type === "ROOM_NAME").length}</b>LABEL</span>
                <span><b className="block text-[#e8efeb]">{aiAnalysis.texts.filter(text => ["ANNOTATION", "NOTE", "SCALE"].includes(text.type)).length}</b>ANNOTATION</span>
                <span><b className="block text-[#e8efeb]">{Math.round(aiAnalysis.confidence * 100)}%</b>confiança média</span>
              </div>}
            </div>
            <label className="mt-3 flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[#bdc9c3]"><span>Visualizar análise do projeto</span><input type="checkbox" checked={showAiOverlay} onChange={e => setShowAiOverlay(e.target.checked)} className="h-4 w-4 accent-[#b7f34a]" /></label>
            {showAiOverlay && <Slider label="Confiança mínima (%)" value={Math.round(aiConfidenceThreshold * 100)} min={0} max={100} onChange={value => setAiConfidenceThreshold(value / 100)} />}
            {showAiOverlay && <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[9px] text-[#aab8b0]"><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#b7f34a]" />Texto exportável</span><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#54a9ff]" />Anotação</span><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#ffd34d]" />Possível cota</span><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-[#ff5c57]" />Baixa confiança</span></div>}
            <label className="mt-3 flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[#bdc9c3]"><span>Exportar textos inteligentes</span><input type="checkbox" checked={exportSmartTexts} onChange={e => setExportSmartTexts(e.target.checked)} className="h-4 w-4 accent-[#b7f34a]" /></label>
            <p className="mt-1 text-[9px] text-[#829087]">{aiAnalysis?.texts.filter(text => ["TEXT", "LABEL", "TITLE", "ANNOTATION"].includes(text.type)).length || 0} textos serão exportados como CAD TEXT.</p>
            {aiAnalysis && <>
              <div className="mt-2 grid grid-cols-2 gap-1 text-center text-[9px] text-[#aab8b0]">
                <span><b className="block text-[#e8efeb]">{aiAnalysis.texts.length}</b>textos</span>
                <span><b className="block text-[#e8efeb]">{aiAnalysis.texts.filter(text => text.type === "TITLE").length}</b>títulos</span>
                <span><b className="block text-[#e8efeb]">{aiAnalysis.texts.filter(text => text.type === "ANNOTATION").length}</b>anotações</span>
                <span><b className="block text-[#e8efeb]">{aiAnalysis.texts.filter(text => text.type === "POSSIBLE_DIMENSION").length}</b>cotas possíveis</span>
                <span><b className="block text-[#e8efeb]">{aiAnalysis.elements?.length || 0}</b>elementos detectados</span>
                <span><b className="block text-[#e8efeb]">{Math.round(aiAnalysis.confidence * 100)}%</b>confiança</span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1 border-t border-[#29372f] pt-2 text-center text-[9px] text-[#aab8b0]">
                <span><b className="block text-[#e8efeb]">{aiAnalysis.elements?.filter(element => ["TEXT", "TITLE", "LABEL", "ANNOTATION"].includes(element.type)).length || 0}</b>textos</span>
                <span><b className="block text-[#b7f34a]">{aiAnalysis.elements?.filter(element => ["EQUIPMENT", "INSTRUMENT", "VALVE", "PUMP", "MOTOR", "PANEL"].includes(element.type)).length || 0}</b>equipamentos</span>
                <span><b className="block text-[#ffd34d]">{aiAnalysis.elements?.filter(element => ["SYMBOL", "CONNECTION"].includes(element.type)).length || 0}</b>símbolos</span>
                <span><b className="block text-[#ffd34d]">{aiAnalysis.elements?.filter(element => element.type === "POSSIBLE_DIMENSION").length || 0}</b>possíveis cotas</span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1 text-center text-[9px] text-[#aab8b0]"><span><b className="block text-[#e8efeb]">{aiAnalysis.visionObjects?.length || 0}</b>objetos detectados</span><span><b className="block text-[#b7f34a]">{aiAnalysis.visionObjects?.length ? Math.round(aiAnalysis.visionObjects.reduce((sum, object) => sum + object.confidence, 0) / aiAnalysis.visionObjects.length * 100) : 0}%</b>confiança dos objetos</span></div>
              <div className="mt-2 grid grid-cols-2 gap-1 border-t border-[#29372f] pt-2 text-center text-[9px] text-[#aab8b0]"><span><b className="block text-[#ff8a3d]">{aiAnalysis.detectedDimensions?.length || 0}</b>cotas detectadas</span><span><b className="block text-[#ff8a3d]">{aiAnalysis.detectedDimensions?.length ? Math.round(aiAnalysis.detectedDimensions.reduce((sum, dimension) => sum + dimension.confidence, 0) / aiAnalysis.detectedDimensions.length * 100) : 0}%</b>confiança das cotas</span></div>
              {aiAnalysis.detectedDimensions?.length > 0 && <div className="mt-2 space-y-1 border-t border-[#29372f] pt-2">{aiAnalysis.detectedDimensions.slice(0, 8).map((dimension, index) => <button key={dimension.id} type="button" onClick={() => setSelectedAiDimension(index)} className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[10px] ${selectedAiDimension === index ? "bg-[#3a2a1f]" : "bg-[#18221b]"}`}><span className="text-[#ffb27d]">{dimension.value} {dimension.unit}</span><span className="text-[#aab8b0]">DIMENSION · {Math.round(dimension.confidence * 100)}%</span></button>)}</div>}
              {aiAnalysis.texts.length > 0 && <div className="mt-3 space-y-1 border-t border-[#29372f] pt-2">{aiAnalysis.texts.slice(0, 8).map((text, index) => <div key={`${text.value}-${index}`} className="rounded bg-[#18221b] px-2 py-1.5 text-[10px]"><div className="flex items-center justify-between gap-2"><span className="truncate text-[#e8efeb]">{text.value}</span><span className="shrink-0 text-[#b7f34a]">{Math.round(text.confidence * 100)}%</span></div><div className="mt-0.5 text-[9px] uppercase tracking-wide text-[#829087]">{text.type.replaceAll("_", " ")} · {text.source}</div></div>)}</div>}
              {selectedAiText !== null && aiAnalysis.texts[selectedAiText] && <div className="mt-3 rounded border border-[#3a5140] bg-[#18221b] p-2 text-[10px] leading-4 text-[#c4d0c9]"><b className="text-[#b7f34a]">Texto selecionado</b><br />Valor: {aiAnalysis.texts[selectedAiText].value}<br />Tipo: {aiAnalysis.texts[selectedAiText].type}<br />Confiança: {Math.round(aiAnalysis.texts[selectedAiText].confidence * 100)}%<br />Origem: {aiAnalysis.texts[selectedAiText].source}<br />Posição: {Math.round(aiAnalysis.texts[selectedAiText].position.x)}, {Math.round(aiAnalysis.texts[selectedAiText].position.y)}<div className="mt-2 flex gap-1"><button type="button" onClick={() => setAiTextFeedback("confirmed")} className="flex-1 rounded bg-[#2a4a2d] py-1 text-[9px] font-bold text-[#caffab]">Confirmar</button><button type="button" onClick={() => setAiTextFeedback("rejected")} className="flex-1 rounded bg-[#4a2929] py-1 text-[9px] font-bold text-[#ffb2ac]">Rejeitar</button></div></div>}
              {selectedAiElement !== null && aiAnalysis.elements?.[selectedAiElement] && <div className="mt-3 rounded border border-[#3a5140] bg-[#18221b] p-2 text-[10px] leading-4 text-[#c4d0c9]"><b className="text-[#b7f34a]">Elemento detectado</b><br />Nome: {aiAnalysis.elements[selectedAiElement].name}<br />Tipo: {aiAnalysis.elements[selectedAiElement].type}<br />Confiança: {Math.round(aiAnalysis.elements[selectedAiElement].confidence * 100)}%<br />Origem: {aiAnalysis.elements[selectedAiElement].source}<br />Posição: {Math.round(aiAnalysis.elements[selectedAiElement].position.x)}, {Math.round(aiAnalysis.elements[selectedAiElement].position.y)}<div className="mt-2 flex gap-1"><button type="button" onClick={() => setAiElementFeedback("confirmed")} className="flex-1 rounded bg-[#2a4a2d] py-1 text-[9px] font-bold text-[#caffab]">Confirmar</button><button type="button" onClick={() => setAiElementFeedback("rejected")} className="flex-1 rounded bg-[#4a2929] py-1 text-[9px] font-bold text-[#ffb2ac]">Rejeitar</button></div></div>}
              {selectedAiDimension !== null && aiAnalysis.detectedDimensions?.[selectedAiDimension] && <div className="mt-3 rounded border border-[#5a3822] bg-[#2a1d15] p-2 text-[10px] leading-4 text-[#ffd9bd]"><b className="text-[#ff8a3d]">Cota selecionada</b><br />Valor: {aiAnalysis.detectedDimensions[selectedAiDimension].value} {aiAnalysis.detectedDimensions[selectedAiDimension].unit}<br />Tipo: DIMENSION<br />Origem: {aiAnalysis.detectedDimensions[selectedAiDimension].source}<br />Confiança: {Math.round(aiAnalysis.detectedDimensions[selectedAiDimension].confidence * 100)}%<br />Orientação: {aiAnalysis.detectedDimensions[selectedAiDimension].orientation}</div>}
            </>}
            </div>
          </div>
          <Slider label="Brilho" value={processing.brightness} min={-100} max={100} onChange={v => setProcessing({ ...processing, brightness: v })} />
          <Slider label="Contraste" value={processing.contrast} min={20} max={250} onChange={v => setProcessing({ ...processing, contrast: v })} />
          <Slider label="Threshold" value={processing.threshold} min={1} max={254} onChange={v => setProcessing({ ...processing, threshold: v })} />
          <Slider label="Suavização da imagem" value={processing.blurRadius} min={0} max={3} onChange={v => setProcessing({ ...processing, blurRadius: v, smooth: v > 0 })} />
          <Slider label="Fechar falhas / gaps" value={processing.morphologyRadius} min={0} max={3} onChange={v => setProcessing({ ...processing, morphologyRadius: v })} />
          <Slider label="Opening / limpar manchas" value={processing.openingRadius} min={0} max={2} onChange={v => setProcessing({ ...processing, openingRadius: v })} />
          <Slider label="Ruído mínimo" value={processing.minComponentArea} min={0} max={100} onChange={v => setProcessing({ ...processing, minComponentArea: v })} />
          <Toggle label="Threshold adaptativo" checked={processing.adaptiveThreshold} onChange={v => setProcessing({ ...processing, adaptiveThreshold: v })} />
          <Toggle label="Remover ruído" checked={processing.removeNoise} onChange={v => setProcessing({ ...processing, removeNoise: v })} />
          <Toggle label="Detectar linhas internas" checked={processing.edgeDetect} onChange={v => setProcessing({ ...processing, edgeDetect: v })} />
          <Toggle label="Inverter cores" checked={processing.invert} onChange={v => setProcessing({ ...processing, invert: v })} />
        </Section>
        <Section title="Vetorização" icon={<ScanLine size={14} />}>
          <label className="text-[10px] uppercase tracking-wider text-[#77867e]">Modo de processamento</label>
          <div className="grid grid-cols-2 gap-1">
            {([["manual", "Manual"], ["auto", "Automático"]] as [LineProcessingMode, string][]).map(([value, label]) => <button key={value} type="button" onClick={() => setLineProcessingMode(value)} className={`rounded-md px-1 py-2 text-[9px] font-bold ${lineProcessingMode === value ? "bg-[#b7f34a] text-[#0c150e]" : "bg-[#18201c] text-[#8f9d95]"}`}>{label}</button>)}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1 border-b border-[#29372f] pb-2 text-center text-[9px] text-[#aab8b0]">
            <span><b className="block text-[#e8efeb]">{lineMetrics.pathsReceived}</b>paths recebidos</span>
            <span><b className="block text-[#e8efeb]">{lineMetrics.detected}</b>linhas analisadas</span>
            <span><b className="block text-[#b7f34a]">{lineMetrics.strong}</b>linhas fortes</span>
            <span><b className="block text-[#e8efeb]">{lineMetrics.medium}</b>linhas médias</span>
            <span><b className="block text-[#e8efeb]">{lineMetrics.weak}</b>linhas fracas</span>
            <span><b className="block text-[#e8efeb]">{lineMetrics.removed}</b>linhas removidas</span>
            <span><b className="block text-[#b7f34a]">{lineMetrics.unified}</b>linhas unificadas</span>
            <span><b className="block text-[#b7f34a]">{lineMetrics.reductionPercent}%</b>redução de paths</span>
            <span><b className="block text-[#b7f34a]">{lineMetrics.beforeSegments} → {lineMetrics.afterSegments}</b>segmentos</span>
            <span><b className="block text-[#b7f34a]">{lineMetrics.improvementPercent}%</b>melhoria</span>
          </div>
          <label className="text-[10px] uppercase tracking-wider text-[#77867e]">Modo de saída</label>
          <div className="grid grid-cols-3 gap-1">{([["pixel", "Pixel"], ["smooth", "Smooth"], ["cad", "CAD Clean"]] as [OutputMode, string][]).map(([value, label]) => <button key={value} onClick={() => setVector({ ...vector, outputMode: value })} className={`rounded-md px-1 py-2 text-[9px] font-bold ${vector.outputMode === value ? "bg-[#b7f34a] text-[#0c150e]" : "bg-[#18201c] text-[#8f9d95]"}`}>{label}</button>)}</div>
          <label className="text-[10px] uppercase tracking-wider text-[#77867e]">Modo</label>
          <select value={vector.mode} onChange={e => setVector({ ...vector, mode: e.target.value as VectorMode })} className="w-full text-xs"><option value="logo">Logo</option><option value="technical">Desenho técnico</option><option value="silhouette">Silhueta</option><option value="outline">Contorno externo</option><option value="precision">Alta precisão</option><option value="cnc">CNC / corte laser</option></select>
          <Slider label="Simplificação" value={vector.simplification} min={0} max={8} step={.1} onChange={v => setVector({ ...vector, simplification: v })} />
          <Slider label="Fragmento mínimo" value={vector.minArea} min={0} max={500} onChange={v => setVector({ ...vector, minArea: v })} />
          <Slider label="Unir pontas próximas" value={vector.joinDistance} min={0} max={12} step={.5} onChange={v => setVector({ ...vector, joinDistance: v })} />
          <Slider label="Suavização do vetor" value={vector.smoothIterations} min={0} max={3} onChange={v => setVector({ ...vector, smoothIterations: v })} />
          <Toggle label="Fechar contornos" checked={vector.closePaths} onChange={v => setVector({ ...vector, closePaths: v })} />
        </Section>
        <Section title="Presets" icon={<Sparkles size={14} />}>
          <div className="grid grid-cols-3 gap-1">{([["fidelity", "Fidelidade"], ["cnc", "Corte/CNC"], ["logo", "Logo"]] as const).map(([value, label]) => <button key={value} onClick={() => { setProcessing(current => ({ ...current, ...presets[value].processing })); setVector(current => ({ ...current, ...presets[value].vector })); }} className="rounded-md bg-[#18201c] px-1 py-2 text-[9px] font-bold text-[#b9c5bf] hover:bg-[#29372f]">{label}</button>)}</div>
        </Section>
        <button onClick={() => { setProcessing(defaultProcessing); setVector(defaultVector); }} className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg border border-[#34413b] py-2 text-xs text-[#a7b3ad]"><RotateCcw size={13} /> Restaurar ajustes</button>
      </aside>
      <button type="button" aria-label="Redimensionar painel de controles" title="Arraste para redimensionar" onPointerDown={panel.startResize} className={`panel-resizer ${panel.resizing ? "is-resizing" : ""}`}><span /></button>

      <div className="preview-panel flex min-w-0 flex-col overflow-hidden">
        <div className="editor-preview-stage flex min-h-0 flex-col" style={{ height: `${verticalPanel.size}px` }}>
        <div className="border-b border-[#26312c] bg-[#0d1210] px-4 py-3">
          <div className="flex gap-1 rounded-lg bg-[#151c19] p-1">{(["original", "processed", "vector"] as const).map(v => <button key={v} onClick={() => setActiveView(v)} className={`rounded-md px-3 py-1.5 text-[10px] font-bold uppercase ${activeView === v ? "bg-[#334039] text-white" : "text-[#7f8e86]"}`}>{v === "original" ? "Original" : v === "processed" ? "Processada" : "Vetor"}</button>)}</div>
          <div className="flex flex-wrap items-center gap-2"><button title="Diminuir zoom" onClick={viewer.zoomOut} className="rounded border border-[#34413b] p-1.5"><ZoomOut size={14} /></button><span className="w-11 text-center text-[10px]">{Math.round(viewer.zoom * 100)}%</span><button title="Aumentar zoom" onClick={viewer.zoomIn} className="rounded border border-[#34413b] p-1.5"><ZoomIn size={14} /></button><button title="Ajustar à tela" onClick={() => viewer.fit(previewViewport.current, doc?.sourceWidth || 0, doc?.sourceHeight || 0)} className="flex items-center gap-1 rounded border border-[#34413b] px-2 py-1.5 text-[9px]"><Maximize2 size={13} /> Ajustar</button><button title="Zoom 100%" onClick={viewer.reset} className="rounded border border-[#34413b] px-2 py-1.5 text-[9px]">100%</button><button type="button" title="Borracha" onClick={() => { setIsEraserMode(value => !value); if (!isEraserMode) setActiveView("processed"); }} className={`flex items-center gap-1 rounded border px-2 py-1.5 text-[9px] font-bold ${isEraserMode ? "border-[#b7f34a] bg-[#b7f34a] text-[#0a120c]" : "border-[#34413b] text-[#aab8b0]"}`}><Eraser size={13} /> Borracha</button>{isEraserMode && <label className="flex items-center gap-1 text-[9px] text-[#aab8b0]" title="Tamanho da borracha"><input type="range" min="1" max="100" value={eraserSize} onChange={event => setEraserSize(Number(event.target.value))} className="w-20 accent-[#b7f34a]" />{eraserSize}px</label>}</div>
        </div>
          {activeView === "vector" && <div className="mt-3 flex flex-wrap items-center gap-2 text-[9px]"><button type="button" onClick={() => setShowPreviewContours(value => !value)} className={`rounded border px-2 py-1 ${showPreviewContours ? "border-[#b7f34a] text-[#b7f34a]" : "border-[#34413b] text-[#7f8e86]"}`}>Contours</button><button type="button" onClick={() => setShowPreviewLayers(value => !value)} className={`rounded border px-2 py-1 ${showPreviewLayers ? "border-[#54a9ff] text-[#54a9ff]" : "border-[#34413b] text-[#7f8e86]"}`}>Layers</button><span className="rounded border border-[#34413b] px-2 py-1 text-[#aab8b0]">Scale: {unit}</span><button type="button" onClick={() => setShowAiOverlay(value => !value)} className={`rounded border px-2 py-1 ${showAiOverlay ? "border-[#b7f34a] text-[#b7f34a]" : "border-[#34413b] text-[#7f8e86]"}`}>Overlay inteligente</button><button type="button" onClick={() => setShowPreviewTexts(value => !value)} className={`rounded border px-2 py-1 ${showPreviewTexts ? "border-[#ff8a3d] text-[#ff8a3d]" : "border-[#34413b] text-[#7f8e86]"}`}>Textos</button></div>}
        <div ref={previewViewport} onPointerDown={isEraserMode ? undefined : viewer.onPointerDown} onPointerMove={isEraserMode ? undefined : viewer.onPointerMove} onPointerUp={isEraserMode ? undefined : viewer.onPointerUp} onPointerCancel={isEraserMode ? undefined : viewer.onPointerCancel} onWheel={viewer.onWheel} className={`checker preview-viewport relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-6 ${isEraserMode ? "cursor-crosshair" : viewer.zoom > 1 ? viewer.panning ? "cursor-grabbing" : "cursor-grab" : "cursor-default"}`}>
          <div style={{ transform: `translate(${viewer.pan.x}px, ${viewer.pan.y}px) scale(${viewer.zoom})`, transformOrigin: "center", width: `${doc?.sourceWidth || 1}px`, height: `${doc?.sourceHeight || 1}px` }} className="preview-content relative shrink-0 overflow-hidden bg-white shadow-2xl">
            <canvas ref={originalCanvas} className={`${activeView === "original" ? "block" : "hidden"} h-full w-full`} />
            <canvas ref={processedCanvas} onPointerDown={isEraserMode ? handleEraserPointerDown : undefined} onPointerMove={isEraserMode ? handleEraserPointerMove : undefined} onPointerUp={isEraserMode ? handleEraserPointerUp : undefined} onPointerCancel={isEraserMode ? handleEraserPointerUp : undefined} onPointerLeave={isEraserMode ? handleEraserPointerLeave : undefined} style={{ touchAction: isEraserMode ? "none" : undefined }} className={`${activeView === "processed" ? "block" : "hidden"} h-full w-full ${isEraserMode ? "cursor-crosshair" : ""}`} />
            {activeView === "vector" && <div className="h-full w-full bg-white" dangerouslySetInnerHTML={{ __html: safeSvg }} />}
            {!isEraserMode && activeView === "vector" && <VectorInspectionOverlay doc={doc} showContours={showPreviewContours} showLayers={showPreviewLayers} onSelect={(path, index) => setSelectedPreviewPath({ path, index })} />}
            {!isEraserMode && activeView === "vector" && showPreviewTexts && <div className="pointer-events-none absolute inset-0">{detectedTexts.map((text, index) => <button key={`${text.text}-${index}`} type="button" className="pointer-events-auto absolute border border-[#ff8a3d] bg-[#ff8a3d]/10 text-[8px] text-[#c95d27]" style={{ left: text.x, top: text.y, width: Math.max(8, text.width), height: Math.max(8, text.height) }} title={`${text.text} · confiança ${Math.round(text.confidence * 100)}%`}><span className="absolute left-0 top-full whitespace-nowrap bg-white px-1">{text.text}</span></button>)}</div>}
            {!isEraserMode && showAiOverlay && aiAnalysis && <><AiAnalysisOverlay elements={aiAnalysis.elements || []} threshold={aiConfidenceThreshold} selectedIndex={selectedAiElement} onSelect={index => { setSelectedAiElement(index); const selected = aiAnalysis.elements?.[index]; const textIndex = selected ? aiAnalysis.texts.findIndex(text => text.value === selected.name && text.position.x === selected.position.x && text.position.y === selected.position.y) : -1; setSelectedAiText(textIndex >= 0 ? textIndex : null); }} /><DimensionOverlay dimensions={aiAnalysis.detectedDimensions || []} threshold={aiConfidenceThreshold} selectedIndex={selectedAiDimension} onSelect={setSelectedAiDimension} /></>}
            {calibrating && doc && <CalibrationOverlay width={doc.sourceWidth} height={doc.sourceHeight} points={calibrationPoints} zoom={viewer.zoom} onPoint={handleCalibrationPoint} />}
          </div>
        </div>
        </div>
        <button type="button" aria-label="Redimensionar altura do preview" title="Arraste para redimensionar. Duplo clique restaura a altura padrão." onPointerDown={verticalPanel.startResize} onDoubleClick={verticalPanel.reset} className={`editor-horizontal-resizer ${verticalPanel.resizing ? "is-resizing" : ""}`}><span /></button>
        <div className="editor-technical-summary">
        <div className="flex items-center gap-3 border-t border-[#26312c] bg-[#101613] px-4 py-2 text-[10px] text-[#93a098]"><MousePointer2 size={12} /><span className="truncate">{message}</span><span className="ml-auto shrink-0 text-[#b7f34a]">{pathCount} caminhos · {pointCount} pontos</span></div>
        <div className="border-t border-[#26312c] bg-[#101613] px-4 py-3">
          <div className="grid grid-cols-2 gap-2 text-[10px] sm:grid-cols-4"><Stat label="Linhas" value={pathCount} /><Stat label="Objetos detectados" value={aiAnalysis?.elements?.length || 0} /><Stat label="Redução de ruído" value={`${cleanupStats.reductionPercent}%`} /><Stat label="Confiança média" value={aiAnalysis ? `${Math.round(aiAnalysis.confidence * 100)}%` : "Informação não disponível"} /></div>
          <div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => exportFile("svg")} className="rounded-lg bg-white px-3 py-2 text-[10px] font-black text-[#111713]">Exportar SVG</button><button type="button" onClick={() => exportFile("dxf")} className="rounded-lg bg-[#b7f34a] px-3 py-2 text-[10px] font-black text-[#0a120c]">Exportar DXF</button><span className="self-center text-[9px] text-[#829087]">Hover para inspecionar · clique para selecionar</span></div>
          {selectedPreviewPath && <div className="mt-2 rounded-lg border border-[#3a5140] bg-[#18221b] p-2 text-[10px] leading-4 text-[#c4d0c9]"><b className="text-[#b7f34a]">Objeto selecionado</b><br />Tipo: {selectedPreviewPath.path.closed ? "Curva/contorno fechado" : "Linha/polilinha"}<br />Layer: {selectedPreviewPath.path.layer}<br />Pontos: {selectedPreviewPath.path.points.length}<br />Dimensão: Informação não disponível<button type="button" onClick={() => setSelectedPreviewPath(null)} className="ml-3 text-[#b7f34a]">Fechar</button></div>}
        </div>
        </div>
      </div>

      <button type="button" aria-label="Redimensionar painel CAD" title="Arraste para redimensionar" onPointerDown={cadPanel.startResize} className={`panel-resizer panel-resizer-right ${cadPanel.resizing ? "is-resizing" : ""}`}><span /></button>
      <aside className="cad-panel border-l border-[#26312c] bg-[#0d1210] p-4">
        {show3d && <div className="mb-5 grid gap-2 border-b border-[#26312c] pb-5"><div className="text-[10px] font-black uppercase tracking-[.12em] text-[#7f8e86]">Modo de visualização 3D</div><button type="button" role="radio" aria-checked={viewMode === "split-3d"} onClick={() => setViewMode("split-3d")} className={`flex items-center justify-between rounded-lg border px-3 py-2.5 text-left text-xs font-black ${viewMode === "split-3d" ? "border-[#b7f34a] bg-[#182019] text-[#b7f34a]" : "border-[#34413b] text-[#dce8e1]"}`}><span><span className="mr-2">{viewMode === "split-3d" ? "●" : "○"}</span>Painel lateral</span><span className="text-[9px] font-normal text-[#829087]">Editor + 3D</span></button><button type="button" role="radio" aria-checked={(viewMode as ViewMode) === "fullscreen-3d"} onClick={() => setViewMode("fullscreen-3d")} className={`flex items-center justify-between rounded-lg border px-3 py-2.5 text-left text-xs font-black ${(viewMode as ViewMode) === "fullscreen-3d" ? "border-[#b7f34a] bg-[#182019] text-[#b7f34a]" : "border-[#34413b] text-[#dce8e1]"}`}><span><span className="mr-2">{(viewMode as ViewMode) === "fullscreen-3d" ? "●" : "○"}</span>Tela cheia</span><span className="text-[9px] font-normal text-[#829087]">Somente 3D</span></button>{viewMode !== "editor" && <button type="button" onClick={() => setViewMode("editor")} className="flex items-center justify-center gap-2 rounded-lg border border-[#34413b] py-2.5 text-xs font-bold text-[#dce8e1]"><ArrowLeft size={14} /> Voltar ao Editor</button>}</div>}
        {viewMode === "split-3d" && <div className="mb-5 border-b border-[#26312c] pb-5"><div className="mb-3 flex items-center gap-2 text-xs font-black uppercase tracking-[.12em] text-[#e7eee9]"><Box size={14} /> Visualização 3D</div>{finalDoc ? <SvgTo3DCadViewer document={finalDoc} svg={svg} fileName={fileName} unit={unit} /> : <div className="rounded-lg border border-[#34413b] p-3 text-[10px] text-[#9faca6]">Vetorize uma imagem para visualizar o modelo 3D.</div>}</div>}
        <Section title="Configurações CAD" icon={<Settings2 size={14} />}>
          <label className="text-[10px] uppercase tracking-wider text-[#77867e]">Unidade de saída</label><div className="grid grid-cols-3 gap-1">{(["mm", "cm", "px"] as Unit[]).map(u => <button key={u} onClick={() => setUnit(u)} className={`rounded-md py-2 text-xs font-bold ${unit === u ? "bg-[#b7f34a] text-[#0c150e]" : "bg-[#18201c] text-[#8f9d95]"}`}>{u}</button>)}</div>
          <div className="grid grid-cols-2 gap-2"><label className="text-[10px] text-[#8d9a93]">Largura<input className="mt-1 w-full" type="number" min="0.1" value={realWidth} onChange={e => updateWidth(+e.target.value)} /></label><label className="text-[10px] text-[#8d9a93]">Altura<input className="mt-1 w-full" type="number" min="0.1" value={realHeight} onChange={e => updateHeight(+e.target.value)} /></label></div>
          <Toggle label="Manter proporção" checked={locked} onChange={setLocked} />
          <div className="rounded-lg border border-[#34413b] bg-[#101613] p-3 text-[10px]">
            <div className="flex items-center gap-2 font-bold text-[#e7eee9]"><Ruler size={13} /> Calibrar escala por medida conhecida</div>
            {!calibrating ? <>
              <p className="mt-1 leading-4 text-[#829087]">Marque dois pontos de uma medida que você conhece (uma cota, uma régua, uma peça) e informe a distância real. A largura e a altura são calculadas sozinhas.</p>
              <button type="button" onClick={startCalibration} disabled={!doc || unit === "px"} className="mt-2 w-full rounded-md bg-[#b7f34a] py-2 text-[10px] font-black text-[#0c150e] disabled:cursor-not-allowed disabled:opacity-40">Calibrar escala</button>
              {unit === "px" && <p className="mt-1 text-[#c9a227]">Escolha mm ou cm para calibrar.</p>}
              {!doc && <p className="mt-1 text-[#829087]">Vetorize uma imagem primeiro.</p>}
            </> : <>
              <p className="mt-1 leading-4 text-[#ffb27a]">{calibrationPoints.length === 0 ? "1. Clique no primeiro ponto da medida." : calibrationPoints.length === 1 ? "2. Clique no segundo ponto. Shift trava na horizontal/vertical." : `Medida marcada: ${Math.round(pixelDistance(calibrationPoints[0], calibrationPoints[1]))} px. Informe o tamanho real.`}</p>
              {calibrationPoints.length === 2 && <div className="mt-2 flex items-center gap-2"><input className="min-w-0 flex-1" type="text" inputMode="decimal" placeholder={`Distância real (${unit})`} value={calibrationDistance} onChange={event => setCalibrationDistance(event.target.value)} onKeyDown={event => { if (event.key === "Enter") applyCalibration(); }} autoFocus /><button type="button" onClick={applyCalibration} className="rounded-md bg-[#b7f34a] px-3 py-2 font-black text-[#0c150e]">Aplicar</button></div>}
              {calibrationError && <p role="alert" className="mt-1 text-[#ff8a7a]">{calibrationError}</p>}
              <button type="button" onClick={cancelCalibration} className="mt-2 w-full rounded-md border border-[#34413b] py-1.5 text-[#aab8b0]">Cancelar</button>
            </>}
            <div className="mt-2 border-t border-[#26312c] pt-2 text-[#8d9a93]">Escala atual: <b className="text-[#e8efeb]">{formatScale(unitsPerPixel, unit)}</b></div>
          </div>
        </Section>
        <Section title="Resumo do vetor" icon={<Layers3 size={14} />}><Stat label="Caminhos" value={pathCount} /><Stat label="Pontos editáveis" value={pointCount} /><Stat label="Layer principal" value="CONTOURS" /><Stat label="Dimensão" value={`${realWidth} × ${realHeight} ${unit}`} /><Stat label="Redução CAD" value={`${cleanupStats.reductionPercent}%`} /><div className="mt-2 text-[9px] text-[#829087]">Antes: {cleanupStats.beforePoints} pontos · Depois: {cleanupStats.afterPoints} pontos · {cleanupStats.beforePaths} → {cleanupStats.afterPaths} caminhos</div></Section>
        <div className="mt-5 rounded-xl border border-[#38483f] bg-[#151e19] p-3 text-[10px] leading-5 text-[#aab7b0]"><b className="text-[#b7f34a]">Contornos contínuos</b><br />O DXF usa LWPOLYLINEs editáveis, suavizadas e organizadas em layers.</div>
        <div className="mt-5 grid gap-2"><button onClick={() => exportFile("dxf")} className="flex items-center justify-center gap-2 rounded-lg bg-[#b7f34a] py-3 text-xs font-black text-[#0a120c]"><Download size={15} /> Exportar DXF</button><button onClick={() => exportFile("svg")} className="flex items-center justify-center gap-2 rounded-lg bg-white py-3 text-xs font-black text-[#111713]"><Download size={15} /> Exportar SVG</button><button onClick={exportPng} className="flex items-center justify-center gap-2 rounded-lg border border-[#3c4943] py-2.5 text-xs font-bold"><FileImage size={14} /> PNG preview</button><button type="button" onClick={handleDownloadImage} className="flex items-center justify-center gap-2 rounded-lg border border-[#b7f34a]/60 bg-[#182019] py-2.5 text-xs font-bold text-[#b7f34a] transition hover:bg-[#b7f34a] hover:text-[#0a120c]"><FileImage size={14} /> Baixar Imagem Tratada</button><button type="button" onClick={() => setPdfExportOpen(true)} className="flex items-center justify-center gap-2 rounded-lg border border-[#54a9ff]/60 bg-[#111b25] py-2.5 text-xs font-bold text-[#8cc7ff] transition hover:border-[#8cc7ff] hover:bg-[#17283a]"><Download size={14} /> Exportar imagem tratada em PDF</button><button onClick={generate3d} className="flex items-center justify-center gap-2 rounded-lg border border-[#b7f34a]/60 bg-[#182019] py-2.5 text-xs font-black text-[#b7f34a]"><Box size={14} /> Gerar modelo 3D</button></div>
        {show3d && <div className="relative mt-2"><button type="button" onClick={() => setShow3dOptions((value) => !value)} className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#b7f34a]/60 bg-[#182019] py-2.5 text-xs font-black text-[#b7f34a]"><ExternalLink size={14} /> Visualizar 3D</button>{show3dOptions && <div className="absolute bottom-full left-0 z-30 mb-2 w-full rounded-xl border border-[#3b4d40] bg-[#101813] p-2 shadow-2xl shadow-black/50"><button type="button" onClick={() => { setViewMode("split-3d"); setShow3dOptions(false); }} className="w-full rounded-lg px-3 py-2 text-left text-[11px] font-bold text-[#dce8e1] transition hover:bg-[#243327] hover:text-[#b7f34a]">Abrir visualizador 3D nesta tela</button>{canOpenStandalone3d ? <a href={`/projetos/${encodeURIComponent(projectId || "")}/3d`} target="_blank" rel="noopener noreferrer" onClick={() => console.info("[vetorcad][3D] opening persisted project", { projectId, persistenceStatus, projectVersion, savedProjectVersion, pathCount: finalDoc?.paths.length || 0, entityCount: finalDoc?.entities?.length || 0, architectureCount: finalDoc?.architectureEntities?.length || 0, topologyCount: finalDoc?.topology?.length || 0, coordinateSystemId: finalDoc?.coordinateSystem?.id || null })} className="mt-1 block w-full rounded-lg px-3 py-2 text-left text-[11px] font-bold text-[#dce8e1] transition hover:bg-[#243327] hover:text-[#b7f34a]">Abrir visualizador 3D em nova guia</a> : <button type="button" onClick={() => setMessage(standalone3dBlockedMessage)} className="mt-1 w-full rounded-lg px-3 py-2 text-left text-[11px] font-bold text-[#dce8e1] transition hover:bg-[#243327] hover:text-[#b7f34a]">Abrir visualizador 3D em nova guia</button>}</div>}</div>}
      </aside>
    </section>}
    <footer className="border-t border-[#26312c] bg-[#080c0b]/90 px-5 py-6 text-center">
      <div className="mx-auto flex max-w-4xl flex-col items-center justify-center gap-5 text-center md:flex-row md:gap-8">
        <div className="max-w-xs">
          <div className="text-sm font-black tracking-[.12em] text-[#b7f34a]">vetorcad</div>
          <div className="mt-2 text-[11px] text-[#8b9a92]">A inteligência aplicada aos seus projetos de engenharia.</div>
        </div>
        <div className="mx-auto hidden h-12 w-px bg-[#304238] md:block" aria-hidden="true" />
        <div className="max-w-xs">
          <div className="text-xs font-black tracking-[.08em] text-[#b7f34a]">Grupo ShiftCore</div>
          <div className="mt-2 text-[11px] text-[#8b9a92]">Tecnologia, inovação e soluções inteligentes.</div>
        </div>
      </div>
    </footer>
    <input ref={input} type="file" accept=".pdf,application/pdf,.png,.jpg,.jpeg,.webp,.tif,.tiff,image/png,image/jpeg,image/webp,image/tiff" className="hidden" onChange={e => loadFile(e.target.files?.[0])} />
    {upgradeModal && <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 px-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-3xl border border-[#b7f34a]/40 bg-[#101613] p-6 text-center shadow-2xl shadow-black/50">
        <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-[#b7f34a] text-[#09120d]"><Sparkles size={22} /></div>
        <h3 className="mt-4 text-xl font-black">Limite diario atingido</h3>
        <p className="mt-3 text-sm leading-6 text-[#9caaa3]">{upgradeModal}</p>
        <div className="mt-6 grid gap-2 sm:grid-cols-2">
          <button type="button" onClick={() => setUpgradeModal("")} className="rounded-xl border border-[#34413b] px-4 py-3 text-xs font-black text-[#d6e0da] transition hover:border-[#b7f34a] hover:text-[#b7f34a]">Agora não</button>
          <a href="/pricing" className="rounded-xl bg-[#b7f34a] px-4 py-3 text-xs font-black text-[#09120d] transition hover:brightness-105">Fazer upgrade</a>
        </div>
      </div>
    </div>}
    {pdfExportOpen && <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 px-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-3xl border border-[#54a9ff]/50 bg-[#101613] p-6 text-[#e8efeb] shadow-2xl shadow-black/50">
        <div className="flex items-start justify-between gap-4"><div><div className="text-xs font-black uppercase tracking-[.18em] text-[#8cc7ff]">Exportação</div><h3 className="mt-2 text-2xl font-black">Exportar imagem tratada em PDF</h3><p className="mt-2 text-sm leading-6 text-[#9caaa3]">A melhor imagem disponível será centralizada e ajustada sem distorção.</p></div><button type="button" onClick={() => setPdfExportOpen(false)} className="rounded-lg px-2 text-xl text-[#829087] hover:text-white" aria-label="Fechar exportação PDF">×</button></div>
        <div className="mt-6 grid gap-4"><label className="text-xs font-bold text-[#aab8b1]">Formato da página<select value={pdfPageSize} onChange={event => setPdfPageSize(event.target.value as PdfPageSize)} className="mt-2 w-full rounded-xl border border-[#34423c] bg-[#0b100e] px-3 py-3 text-sm text-[#e8efeb]"><option value="A4">A4 · 210 × 297 mm</option><option value="A3">A3 · 297 × 420 mm</option><option value="A2">A2 · 420 × 594 mm</option><option value="A1">A1 · 594 × 841 mm</option><option value="A0">A0 · 841 × 1189 mm</option></select></label><div><div className="text-xs font-bold text-[#aab8b1]">Orientação</div><div className="mt-2 grid grid-cols-2 gap-2"><button type="button" onClick={() => setPdfOrientation("portrait")} className={`rounded-xl border px-3 py-3 text-xs font-black ${pdfOrientation === "portrait" ? "border-[#54a9ff] bg-[#17283a] text-[#8cc7ff]" : "border-[#34423c] text-[#9caaa3]"}`}>Retrato</button><button type="button" onClick={() => setPdfOrientation("landscape")} className={`rounded-xl border px-3 py-3 text-xs font-black ${pdfOrientation === "landscape" ? "border-[#54a9ff] bg-[#17283a] text-[#8cc7ff]" : "border-[#34423c] text-[#9caaa3]"}`}>Paisagem</button></div></div></div>
        <div className="mt-6 flex gap-2"><button type="button" onClick={() => setPdfExportOpen(false)} disabled={pdfExporting} className="flex-1 rounded-xl border border-[#34423c] px-4 py-3 text-xs font-black text-[#d6e0da] disabled:opacity-50">Cancelar</button><button type="button" onClick={() => { void handleExportPdf(); }} disabled={pdfExporting} className="flex-1 rounded-xl bg-[#54a9ff] px-4 py-3 text-xs font-black text-[#07101a] disabled:cursor-wait disabled:opacity-60">{pdfExporting ? pdfExportStage === "preparing" ? "Preparando..." : pdfExportStage === "creating" ? "Criando PDF..." : "Finalizando..." : "Gerar PDF"}</button></div>
      </div>
    </div>}
  </main>;
}

function Section({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) { return <section className="mb-5 border-b border-[#26312c] pb-5"><h3 className="mb-4 flex items-center gap-2 text-xs font-black uppercase tracking-[.12em] text-[#e7eee9]">{icon}{title}<ChevronDown size={12} className="ml-auto text-[#74847b]" /></h3><div className="grid gap-4">{children}</div></section>; }
function Stat({ label, value }: { label: string; value: React.ReactNode }) { return <div className="flex items-center justify-between text-[10px] text-[#829189]"><span>{label}</span><b className="text-[#dce6e0]">{value}</b></div>; }
function Feature({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) { return <div className="panel rounded-xl p-3 md:p-4"><div className="text-[#b7f34a] [&>svg]:h-4 [&>svg]:w-4">{icon}</div><div className="mt-3 text-xs font-bold">{title}</div><div className="mt-1 text-[10px] text-[#7f8d85]">{text}</div></div>; }
