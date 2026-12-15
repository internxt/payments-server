import { FastifyInstance } from 'fastify';

export const PREVIEW_HEADER = 'internxt-preview';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * Whether the client asked to see what is not released yet, such as the products marked only for preview.
     */
    isPreview: boolean;
  }
}

export function registerPreview(app: FastifyInstance) {
  app.decorateRequest('isPreview', false);
  app.addHook('onRequest', (request, _reply, done) => {
    request.isPreview = request.headers[PREVIEW_HEADER] === 'true';
    done();
  });
}
