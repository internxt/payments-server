import { FastifyInstance } from 'fastify';
import Logger from '../Logger';
import { Tier } from '../core/users/Tier';
import { setupAuth } from '../plugins/auth';
import { type Dependencies } from '../dependencies';
import { ALLOWED_CURRENCIES } from '../types/payment';
import { UserType } from '../core/users/User';

export function productsController({
  productsService,
  cacheService,
  config,
}: Pick<Dependencies, 'productsService' | 'cacheService' | 'config'>) {
  return async function (fastify: FastifyInstance) {
    await setupAuth(fastify, {
      secret: config.JWT_SECRET,
      isTest: config.isTest,
      rateLimit: {
        timeWindow: '1 minute',
        max: 20,
      },
    });

    fastify.get(
      '/',
      async (req, res): Promise<{ featuresPerService: { antivirus: boolean; backups: boolean } } | Error> => {
        const userUuid = req.user.payload.uuid;
        const ownersId = req.user.payload.workspaces?.owners ?? [];

        try {
          const mergedFeatures = await productsService.getApplicableTierForUser({
            userUuid,
            ownersId,
          });

          const antivirusEnabled = mergedFeatures.featuresPerService.antivirus.enabled;
          const backupsEnabled = mergedFeatures.featuresPerService.backups.enabled;

          return res.status(200).send({
            featuresPerService: {
              antivirus: antivirusEnabled,
              backups: backupsEnabled,
            },
          });
        } catch (error) {
          Logger.error(`[PRODUCTS/GET]: Error ${(error as Error).message} for user ${userUuid}`);
          return res.status(500).send({ message: 'Internal Server Error' });
        }
      },
    );

    fastify.get<{
      Querystring: {
        type?: UserType;
        currency?: string;
      };
    }>(
      '/available',
      {
        schema: {
          querystring: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: Object.values(UserType) },
              currency: { type: 'string', enum: ALLOWED_CURRENCIES },
            },
          },
        },
        config: {
          rateLimit: {
            max: 30,
            timeWindow: '1 minute',
          },
          skipAuth: true,
        },
      },
      async (request, reply) => {
        const { type, currency } = request.query;

        const cachedProducts = await cacheService.getAvailableProducts(type, currency);
        if (cachedProducts) {
          return reply.status(200).send(cachedProducts);
        }

        const availableProducts = await productsService.getAvailableProducts(type, currency);
        if (availableProducts.length > 0) {
          await cacheService.setAvailableProducts(type, currency, availableProducts);
        }

        return reply.status(200).send(availableProducts);
      },
    );

    fastify.get<{ Params: { productId: string }; Querystring: { currency?: string } }>(
      '/:productId/prices',
      {
        schema: {
          params: {
            type: 'object',
            required: ['productId'],
            properties: {
              productId: { type: 'string', pattern: '^prod_[A-Za-z0-9]+$', maxLength: 64 },
            },
          },
          querystring: {
            type: 'object',
            properties: {
              currency: { type: 'string', enum: ALLOWED_CURRENCIES },
            },
          },
        },
        config: {
          rateLimit: {
            max: 30,
            timeWindow: '1 minute',
          },
          skipAuth: true,
        },
      },
      async (request, reply) => {
        const { productId } = request.params;
        const { currency } = request.query;

        const cachedPrices = await cacheService.getProductPrices(productId, currency);
        if (cachedPrices) {
          return reply.status(200).send(cachedPrices);
        }

        const prices = await productsService.getPricesByProductId(productId, currency);
        await cacheService.setProductPrices(productId, currency, prices);

        return reply.status(200).send(prices);
      },
    );

    fastify.get('/tier', async (req, rep): Promise<Tier> => {
      const userUuid = req.user.payload.uuid;
      const ownersId = req.user.payload.workspaces?.owners ?? [];

      try {
        try {
          const cachedUserTier = await cacheService.getUserTier(userUuid);

          if (cachedUserTier) {
            return rep.status(200).send(cachedUserTier);
          }
        } catch (cacheError) {
          Logger.error(
            `[TIER PRODUCT/CACHE_READ_ERROR]: ${(cacheError as Error).message || cacheError} for user ${userUuid}`,
          );
        }

        const mergedFeatures = await productsService.getApplicableTierForUser({
          userUuid,
          ownersId,
        });

        try {
          await cacheService.setUserTier(userUuid, mergedFeatures);
        } catch (cacheError) {
          Logger.error(
            `[TIER PRODUCT/CACHE_WRITE_ERROR]: ${(cacheError as Error).message || cacheError} for user ${userUuid}`,
          );
        }

        return rep.status(200).send(mergedFeatures);
      } catch (error) {
        Logger.error(`[TIER PRODUCT/ERROR]: ${(error as Error).message || error} for user ${userUuid}`);
        return rep.status(500).send({ message: 'Internal server error' });
      }
    });
  };
}
