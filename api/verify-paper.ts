import { evaluatePaperWithGemini, type VerifyPaperBody } from '../server/aiVerification';
import {
  assertHttpMethod,
  readJsonBody,
  sendJson,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../server/httpHelpers';

export default async function handler(
  req: ServerlessRequest,
  res: ServerlessResponse
): Promise<void> {
  if (!assertHttpMethod(req, res, 'POST')) return;

  const parsed = await readJsonBody<VerifyPaperBody>(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { available: false, reason: parsed.error });
    return;
  }

  const outcome = await evaluatePaperWithGemini(parsed.body);
  if (!outcome.available) {
    sendJson(res, outcome.httpStatus ?? 200, { available: false, reason: outcome.reason });
    return;
  }

  sendJson(res, 200, {
    available: true,
    modelName: outcome.modelName,
    paperSynthesisNote: outcome.paperSynthesisNote,
  });
}
