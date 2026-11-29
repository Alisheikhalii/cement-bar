import { ArgumentsHost, Catch, ExceptionFilter, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { mapError } from './error-mapping';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const mapped = mapError(exception);
    if (mapped.unexpected) {
      this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    }
    if (res.headersSent) return;
    // Tell well-behaved clients (k6, the web API client) how long to wait before retrying capacity
    // errors. Kept short: the condition clears as soon as the pool frees a connection.
    if (mapped.status === 503) res.setHeader('Retry-After', '2');
    res.status(mapped.status).json(mapped.body);
  }
}
