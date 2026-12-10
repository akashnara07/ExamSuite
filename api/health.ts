import { getHealthPayload } from '../server/aiVerification';
import {
  assertHttpMethod,
  sendJson,
  type ServerlessRequest,
  type ServerlessResponse,
} from '../server/httpHelpers';

export default async function handler(
  req: ServerlessRequest,
  res: ServerlessResponse
): Promise<void> {
  if (!assertHttpMethod(req, res, 'GET')) return;
  sendJson(res, 200, getHealthPayload());
}
