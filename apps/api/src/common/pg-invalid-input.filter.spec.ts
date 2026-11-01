import { ArgumentsHost, NotFoundException } from '@nestjs/common';
import { PgInvalidInputFilter } from './pg-invalid-input.filter';

function run(error: unknown) {
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const host = { switchToHttp: () => ({ getResponse: () => ({ status, headersSent: false }) }) } as unknown as ArgumentsHost;
  new PgInvalidInputFilter().catch(error, host);
  return { status, json };
}

describe('PgInvalidInputFilter', () => {
  it('turns a failed uuid cast into a 404', () => {
    expect(run(Object.assign(new Error('bad uuid'), { code: '22P02' })).status).toHaveBeenCalledWith(404);
  });

  it('passes HTTP exceptions through', () => {
    expect(run(new NotFoundException('Role not found')).status).toHaveBeenCalledWith(404);
  });

  it('hides anything else behind a generic 500', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { status, json } = run(new Error('connection string with secrets'));
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ statusCode: 500, message: 'Internal server error' });
  });
});
