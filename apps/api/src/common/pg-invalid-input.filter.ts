import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';

const INVALID_TEXT_REPRESENTATION = '22P02';

/**
 * A malformed id in a URL reaches Postgres as a failed uuid cast. It names
 * nothing that exists, so it's a 404, not a server fault. Everything else
 * gets the same generic 500 Nest would have sent.
 */
@Catch()
export class PgInvalidInputFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) return;

    const httpError = error as { getStatus?: () => number; getResponse?: () => unknown; code?: string };
    if (typeof httpError.getStatus === 'function') {
      response.status(httpError.getStatus()).json(httpError.getResponse?.());
      return;
    }
    if (httpError.code === INVALID_TEXT_REPRESENTATION) {
      response.status(HttpStatus.NOT_FOUND).json({ statusCode: 404, message: 'Not found' });
      return;
    }
    console.error(error);
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ statusCode: 500, message: 'Internal server error' });
  }
}
