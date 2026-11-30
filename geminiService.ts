import { GoogleGenAI, GenerateContentResponse } from "@google/genai";
import { UserPreferences, Course, Lesson, Unit } from "./types";
import { SKELETON_PROMPT, SKELETON_SCHEMA, UNIT_CONTENT_PROMPT, UNIT_CONTENT_SCHEMA, GRADE_SCHEMA } from "./constants";

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number, errorMessage: string): Promise<T> => {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(errorMessage)), timeoutMs)
    ),
  ]);
};

function cleanAndParseJson(text: string): any {
  if (!text) return null;
  let trimmed = text.trim();
  if (trimmed.startsWith("```json")) trimmed = trimmed.replace(/^```json/, "");
  if (trimmed.endsWith("```")) trimmed = trimmed.replace(/```$/, "");
  
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  
  let start = -1, end = -1;
  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    start = firstBrace; end = lastBrace;
  } else if (firstBracket !== -1) {
    start = firstBracket; end = lastBracket;
  }
  
  if (start !== -1 && end !== -1) trimmed = trimmed.substring(start, end + 1);
  
  try {
    return JSON.parse(trimmed);
  } catch (e) {
    console.error("Error parseando JSON de la IA:", e);
    return null;
  }
}

const getAiClient = () => {
  const apiKey = process.env.API_KEY;
  if (!apiKey) throw new Error("API_KEY_MISSING");
  return new GoogleGenAI({ apiKey });
};

// Modelos a probar en orden. Si Google retira uno (error 404), se usa el siguiente.
// Se puede forzar uno con la variable GEMINI_MODEL en Vercel.
const MODELS = [
  process.env.GEMINI_MODEL,
  "gemini-3-flash-preview",
  "gemini-flash-latest",
  "gemini-2.5-flash",
].filter((m): m is string => !!m);

const isModelNotFound = (error: any): boolean => {
  const msg = String(error?.message || error);
  return error?.status === 404 || /not found|NOT_FOUND|is not supported|404/i.test(msg);
};

async function generateWithFallback(ai: GoogleGenAI, params: any): Promise<GenerateContentResponse> {
  let lastError: any;
  for (const model of MODELS) {
    try {
      return await ai.models.generateContent({ ...params, model });
    } catch (error: any) {
      lastError = error;
      if (!isModelNotFound(error)) throw error;
      console.warn(`Modelo ${model} no disponible, probando el siguiente...`);
    }
  }
  throw lastError;
}

// Traduce el error técnico a un mensaje entendible para el docente.
export function describeAiError(error: any): string {
  const msg = String(error?.message || error);
  if (msg === "API_KEY_MISSING") {
    return "No hay API key configurada. En Vercel agrega la variable API_KEY (Settings → Environment Variables) y vuelve a desplegar (Redeploy).";
  }
  if (/API key not valid|API_KEY_INVALID|permission|403|401/i.test(msg)) {
    return "La API key fue rechazada por Google. Verifica que sea una llave válida de Google AI Studio, sin espacios, y vuelve a desplegar en Vercel.";
  }
  if (/quota|RESOURCE_EXHAUSTED|429/i.test(msg)) {
    return "Se alcanzó el límite de uso de la API key. Espera unos minutos o revisa tu cuota en Google AI Studio.";
  }
  if (isModelNotFound(error)) {
    return "Ningún modelo de Gemini está disponible para esta llave. Configura GEMINI_MODEL en Vercel con un modelo vigente.";
  }
  if (/TIMEOUT/.test(msg)) {
    return "La IA tardó demasiado en responder. Intenta con menos imágenes o vuelve a intentarlo.";
  }
  if (/JSON_INVALID|JSON_PARSE_FAILED/.test(msg)) {
    return "La IA respondió en un formato inesperado. Intenta de nuevo.";
  }
  return `Error de la IA: ${msg}`;
}

export async function generateCourseSkeleton(prefs: UserPreferences): Promise<Course> {
  const ai = getAiClient();
  const parts: any[] = [{ text: SKELETON_PROMPT(prefs) }];
  
  if (prefs.syllabusImages && prefs.syllabusImages.length > 0) {
    prefs.syllabusImages.forEach((imgBase64) => {
      const mimeTypeMatch = imgBase64.match(/^data:(image\/[a-zA-Z]+);base64,/);
      if (mimeTypeMatch) {
        const mimeType = mimeTypeMatch[1];
        const data = imgBase64.replace(/^data:image\/[a-zA-Z]+;base64,/, "");
        parts.push({
          inlineData: { mimeType: mimeType, data: data }
        });
      }
    });
  }

  try {
    const response = await withTimeout<GenerateContentResponse>(
      generateWithFallback(ai, {
        contents: { parts: parts },
        config: {
          responseMimeType: "application/json",
          responseSchema: SKELETON_SCHEMA,
          temperature: 0.1 
        },
      }),
      120000,
      "TIMEOUT_SKELETON"
    );
    
    const raw = cleanAndParseJson(response.text || "");
    if (!raw) throw new Error("JSON_INVALID");
    const courseId = `course_${Date.now()}`;
    
    // Sanitización de la Instrumentación
    const instrumentation = raw.instrumentation ? {
      characterization: raw.instrumentation.characterization || "Análisis técnico de la asignatura.",
      didacticIntent: raw.instrumentation.didacticIntent || "Propósito educativo y competencias.",
      subjectCompetency: raw.instrumentation.subjectCompetency || "Competencia profesional a desarrollar.",
      analysisByUnit: (raw.instrumentation.analysisByUnit || []).map((u: any) => ({
        unitTitle: u.unitTitle || "Unidad sin título",
        competencyDescription: u.competencyDescription || "Descripción técnica.",
        indicatorsOfReach: u.indicatorsOfReach || "A, B, C, D",
        hours: u.hours && u.hours !== "N/A" ? u.hours : "10/6"
      })),
      evaluationMatrix: (raw.instrumentation.evaluationMatrix || []).map((m: any) => ({
        evidence: m.evidence || "Evidencia",
        percentage: m.percentage || 20,
        indicators: m.indicators || "A, B",
        evaluationType: m.evaluationType || "Formativa"
      })),
      calendar: (raw.instrumentation.calendar || []).map((c: any) => ({
        week: c.week || 1,
        planned: c.planned || "Actividad"
      }))
    } : undefined;
    
    return {
      id: courseId,
      createdAt: Date.now(),
      title: raw.title || prefs.topic,
      duration: raw.duration || "64 horas",
      subjectCode: raw.subjectCode || "TEC-GEN",
      description: raw.description || "",
      profile: prefs.profile,
      instrumentation: instrumentation,
      units: (raw.units || []).map((u: any, i: number) => ({
        id: `${courseId}_u${i}`,
        title: u.title || `Unidad ${i+1}`,
        summary: u.summary || "",
        lessons: [],
      })),
      studentList: [],
      masterGrades: []
    };
  } catch (error) { 
    console.error("Error en generateCourseSkeleton:", error);
    throw error; 
  }
}

export async function generateUnitContent(unit: Unit, level: string, retryCount = 0): Promise<Lesson[]> {
  const ai = getAiClient();
  const enhancedPrompt = UNIT_CONTENT_PROMPT(unit.title, unit.summary, level);

  try {
    const response = await withTimeout<GenerateContentResponse>(
      generateWithFallback(ai, {
        contents: enhancedPrompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: UNIT_CONTENT_SCHEMA,
          temperature: 0.2
        },
      }),
      90000,
      "TIMEOUT_UNIT"
    );

    const rawData = cleanAndParseJson(response.text || "");
    if (!rawData || !rawData.lessons) throw new Error("JSON_PARSE_FAILED");

    return rawData.lessons.map((l: any, i: number) => ({
      id: `${unit.id}_l${i}_${Date.now()}`,
      title: l.title || `Lección ${i + 1}`,
      blocks: (l.blocks || []).map((b: any) => ({
        type: b.type || 'theory',
        title: b.title || 'Contenido',
        content: b.content || 'Sin contenido disponible.',
        weight: b.weight || 0,
        testQuestions: b.testQuestions || [],
        rubric: b.rubric || [] 
      }))
    }));
  } catch (error: any) {
    if (retryCount < 1) {
      return generateUnitContent(unit, level, retryCount + 1);
    }
    throw error;
  }
}

export async function gradeSubmission(submission: any) {
  const ai = getAiClient();
  const response: GenerateContentResponse = await generateWithFallback(ai, {
    contents: `Evalúa técnicamente la siguiente entrega académica.
    Actividad: ${submission.activityTitle}
    Contenido: ${submission.content}`,
    config: { 
      responseMimeType: "application/json", 
      responseSchema: GRADE_SCHEMA,
      temperature: 0.0
    }
  });
  return cleanAndParseJson(response.text || "") || { score: 0 };
}
