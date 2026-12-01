// RFC 9457 problem details: the one error shape of the /v1 API.

import type { JsonObject, JsonValue } from '@developing-country/domain/json'
import { ApiError } from '../errors'

export const PROBLEM_CONTENT_TYPE = 'application/problem+json; charset=utf-8'

/** Every problem code the API can return, with its fixed title. The reference docs list these. */
export const PROBLEMS = {
  missing_api_key: { status: 401, title: 'An API key is required' },
  invalid_api_key: { status: 401, title: 'The API key is not valid' },
  revoked_api_key: { status: 401, title: 'The API key has been revoked' },
  expired_api_key: { status: 401, title: 'The API key was rotated and has expired' },
  suspended: { status: 403, title: 'This key or its organisation is suspended' },
  origin_not_allowed: { status: 403, title: 'This key may not be used from this website' },
  dataset_withheld: { status: 403, title: 'This dataset is not available to your organisation' },
  dataset_not_on_key: { status: 403, title: 'This key is limited to other datasets' },
  not_found: { status: 404, title: 'No such resource' },
  unknown_dataset: { status: 404, title: 'No such dataset' },
  not_a_table: { status: 404, title: 'This dataset has no rows endpoint' },
  no_features: { status: 404, title: 'This dataset has no features endpoint' },
  method_not_allowed: { status: 405, title: 'Method not allowed' },
  not_acceptable: { status: 406, title: 'That format is not available' },
  invalid_parameter: { status: 400, title: 'A query parameter is not valid' },
  unknown_parameter: { status: 400, title: 'Unknown query parameter' },
  invalid_filter: { status: 400, title: 'A filter value has the wrong type' },
  invalid_query: { status: 400, title: 'The query is not valid for this dataset' },
  date_range_required: { status: 400, title: 'A date range is required for this dataset' },
  result_too_large: { status: 413, title: 'The result is too large to page through' },
  rate_limited: { status: 429, title: 'Too many requests' },
  quota_exceeded: { status: 429, title: 'The monthly quota is used up' },
  dataset_unavailable: { status: 503, title: 'The dataset is temporarily unavailable' },
  internal_error: { status: 500, title: 'Something went wrong on our side' },
} as const satisfies Record<string, { status: number; title: string }>

export type ProblemCode = keyof typeof PROBLEMS

export class Problem extends Error {
  readonly status: number
  constructor(
    readonly code: ProblemCode,
    readonly detail: string,
    readonly extras: JsonObject = {},
  ) {
    super(detail)
    this.status = PROBLEMS[code].status
  }
}

export function problemBody(problem: Problem, context: { docs: string; instance: string; requestId: string }): JsonObject {
  return {
    type: `${context.docs}#problem-${problem.code}`,
    title: PROBLEMS[problem.code].title,
    status: problem.status,
    detail: problem.detail,
    instance: context.instance,
    code: problem.code,
    request_id: context.requestId,
    ...problem.extras,
  }
}

const QUERY_ERRORS: Record<string, ProblemCode> = {
  unknown_parameter: 'unknown_parameter',
  invalid_filter: 'invalid_filter',
  invalid_query: 'invalid_query',
  date_range_required: 'date_range_required',
  export_too_large: 'result_too_large',
  unknown_dataset: 'unknown_dataset',
  unknown_table: 'unknown_dataset',
  operator_unavailable: 'not_a_table',
  dataset_unavailable: 'dataset_unavailable',
  version_selection_unavailable: 'invalid_parameter',
  invalid_version_id: 'invalid_parameter',
}

const DETAILS: Partial<Record<ProblemCode, string>> = {
  unknown_parameter: 'A query parameter is neither a reserved parameter nor a field of this dataset.',
  invalid_filter: 'A filter value does not match the type of its field.',
  invalid_query: 'The filter, sort or field list does not fit this dataset. See `issues`.',
  result_too_large: 'More rows match than the API can page through. Add a filter.',
  unknown_dataset: 'No dataset has this id. List them at /v1/datasets.',
  not_a_table: 'This dataset is spatial. Use the links under `distributions` on the dataset.',
  dataset_unavailable: 'The dataset could not be read just now. Try again shortly.',
}

/**
 * The query engine reports failures as ApiError whose message is a JSON object
 * ({ error, ...context }). Translate those into problems so a /v1 caller never
 * sees the internal shape; anything unrecognised becomes a plain 500.
 */
export function problemFromError(error: unknown): Problem {
  if (error instanceof Problem) return error
  if (error instanceof ApiError && error.message.startsWith('{')) {
    try {
      const body = JSON.parse(error.message) as Record<string, JsonValue>
      const code = QUERY_ERRORS[String(body.error)]
      if (code) {
        const { error: _error, message, list: _list, hint: _hint, ...extras } = body
        const detail = typeof message === 'string' ? message : DETAILS[code] ?? PROBLEMS[code].title
        return new Problem(code, detail, extras)
      }
      if (error.status === 400) return new Problem('invalid_query', String(body.message ?? body.error ?? 'The query is not valid.'))
    } catch {
      /* fall through */
    }
  }
  return new Problem('internal_error', 'The request could not be completed. Quote the request id if you report this.')
}
