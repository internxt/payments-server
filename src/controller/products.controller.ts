import { FastifyInstance } from 'fastify';
import Logger from '../Logger';
import { Tier } from '../core/users/Tier';
import { setupAuth } from '../plugins/auth';
import { type Dependencies } from '../dependencies';
import { ALLOWED_CURRENCIES } from '../types/payment';
import { UserType } from '../core/users/User';
import { UserNotFoundError } from '../errors/PaymentErrors';
import { ProductPrice } from '../types/products';

export function productsController({
  productsService,
  paymentService,
  usersService,
  cacheService,
  config,
}: Pick<Dependencies, 'productsService' | 'paymentService' | 'usersService' | 'cacheService' | 'config'>) {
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
        const preview = request.isPreview;

        const cachedProducts = await cacheService.getAvailableProducts(type, currency, preview);
        if (cachedProducts) {
          return reply.status(200).send(cachedProducts);
        }

        const availableProducts = await productsService.getAvailableProducts(type, currency, preview);
        if (availableProducts.length > 0) {
          await cacheService.setAvailableProducts(type, currency, preview, availableProducts);
        }

        return reply.status(200).send(availableProducts);
      },
    );

    fastify.get<{
      Params: { productId: string };
      Querystring: { currency?: string; country?: string; promoCodeName?: string };
    }>(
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
              country: { type: 'string', pattern: '^[A-Za-z]{2}$' },
              promoCodeName: { type: 'string', minLength: 1, maxLength: 64 },
            },
          },
        },
        config: {
          rateLimit: {
            max: 30,
            timeWindow: '1 minute',
          },
          allowAnonymous: true,
        },
      },
      async (request, reply) => {
        const { productId } = request.params;
        const { currency, country, promoCodeName } = request.query;
        const preview = request.isPreview;

        let prices: ProductPrice[];
        const cachedPrices = await cacheService.getProductPrices(productId, currency, preview);
        if (cachedPrices) {
          prices = cachedPrices;
        } else {
          prices = await productsService.getPricesByProductId(productId, currency, preview);
          await cacheService.setProductPrices(productId, currency, preview, prices);
        }

        const userUuid = request.user?.payload?.uuid;
        const user = userUuid
          ? await usersService.findUserByUuid(userUuid).catch((err) => {
              if (err instanceof UserNotFoundError) return null;
              throw err;
            })
          : null;
        const pricesWithTaxes = await paymentService.getPricesWithTaxes({
          productId,
          prices,
          promoCodeName,
          customerId: user?.customerId,
          country,
        });

        return reply.status(200).send(pricesWithTaxes);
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
