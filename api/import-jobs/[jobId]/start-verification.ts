import {
  assertHttpMethod,
  getQueryParam,
  readJsonBody,
  sendJson,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../../../server/httpHelpers';
import {
  executeImportJobVerificationBatch,
  type ImportJobVerificationRequestBody,
} from '../../../server/importJobWorker';

export default async function handler(
  req: ServerlessRequest,
  res: ServerlessResponse
): Promise<void> {
  if (!assertHttpMethod(req, res, 'POST')) return;

  const parsed = await readJsonBody<ImportJobVerificationRequestBody>(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { ok: false, error: parsed.error });
    return;
  }

  const jobId = getQueryParam(req, 'jobId');
  const result = await executeImportJobVerificationBatch({
    jobId,
    authHeader: req.headers.authorization,
    requestBody: parsed.body,
    retryFailedOnly: false,
  });

  sendJson(res, result.statusCode, result.body);
}
