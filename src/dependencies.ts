import axios from 'axios';
import { MongoClient } from 'mongodb';
import Stripe from 'stripe';

import { type AppConfig } from './config';
import { MongoDBCouponsRepository } from './core/coupons/MongoDBCouponsRepository';
import { MongoDBUsersCouponsRepository } from './core/coupons/MongoDBUsersCouponsRepository';
import { DynamicConfigKey } from './core/infra/DynamicConfigRepository';
import { MongoDBDynamicConfigRepository } from './core/infra/MongoDBDynamicConfigRepository';
import { ApplyUserTier } from './core/users/ApplyUserTier';
import { DetermineLifetimeConditions } from './core/users/DetermineLifetimeConditions';
import { ResolvePlanToApply } from './core/users/ResolvePlanToApply';
import { MongoDBDisplayBillingRepository } from './core/users/MongoDBDisplayBillingRepository';
import { MongoDBLicenseCodesRepository } from './core/users/MongoDBLicenseCodesRepository';
import { MongoDBProductsRepository } from './core/users/MongoDBProductsRepository';
import { MongoDBTiersRepository } from './core/users/MongoDBTiersRepository';
import { MongoDBUserFeatureOverridesRepository } from './core/users/MongoDBUserFeatureOverridesRepository';
import { MongoDBUsersRepository } from './core/users/MongoDBUsersRepository';
import { MongoDBUsersTiersRepository } from './core/users/MongoDBUsersTiersRepository';
import { StripeAdapter } from './infrastructure/adapters/stripe.adapter';
import { createHttpClient } from './infrastructure/http/httpClient';
import { createRouteGuards, type RouteGuards } from './plugins/route-guards';
import CacheService from './services/cache.service';
import { ConfirmationTokenService } from './services/confirmationToken.service';
import { HealthService } from './services/health.service';
import { KlaviyoTrackingService } from './services/klaviyo.service';
import { LicenseCodesService } from './services/licenseCodes.service';
import { MailService } from './services/mail.service';
import { ObjectStorageService } from './services/objectStorage.service';
import { PaymentService } from './services/payment.service';
import { PreCreatedUserService } from './services/preCreatedUser.service';
import { ProductsService } from './services/products.service';
import { StorageService } from './services/storage.service';
import { TiersService } from './services/tiers.service';
import { UserFeaturesOverridesService } from './services/userFeaturesOverride.service';
import { UsersService } from './services/users.service';
import { ObjectStorageWebhookHandler } from './webhooks/events/ObjectStorageWebhookHandler';
import { InvoiceCompletedHandler } from './webhooks/events/invoices/InvoiceCompletedHandler';
import { createStripeClient } from './app/integrations/stripe/client';
import { StripeProvider } from './app/integrations/stripe/provider';

export interface Dependencies {
  config: AppConfig;
  stripe: Stripe;
  stripeAdapter: StripeAdapter;
  stripeProvider: StripeProvider;
  paymentService: PaymentService;
  storageService: StorageService;
  usersService: UsersService;
  cacheService: CacheService;
  tiersService: TiersService;
  licenseCodesService: LicenseCodesService;
  objectStorageService: ObjectStorageService;
  userFeaturesOverridesService: UserFeaturesOverridesService;
  productsService: ProductsService;
  healthService: HealthService;
  preCreatedUserService: PreCreatedUserService;
  confirmationTokenService: ConfirmationTokenService;
  determineLifetimeConditions: DetermineLifetimeConditions;
  determineUserTier: ResolvePlanToApply;
  invoiceCompletedHandler: InvoiceCompletedHandler;
  klaviyoTrackingService: KlaviyoTrackingService;
  routeGuards: RouteGuards;
  /** Closes the connections the app keeps open (Redis and Mongo). */
  closeConnections: () => Promise<void>;
}

export async function buildDependencies(config: AppConfig): Promise<Dependencies> {
  const mongoClient = await new MongoClient(config.MONGO_URI).connect();
  const usersRepository = new MongoDBUsersRepository(mongoClient);
  const licenseCodesRepository = new MongoDBLicenseCodesRepository(mongoClient);
  const displayBillingRepository = new MongoDBDisplayBillingRepository(mongoClient);
  const couponsRepository = new MongoDBCouponsRepository(mongoClient);
  const usersCouponsRepository = new MongoDBUsersCouponsRepository(mongoClient);
  const productsRepository = new MongoDBProductsRepository(mongoClient);
  const tiersRepository = new MongoDBTiersRepository(mongoClient);
  const usersTiersRepository = new MongoDBUsersTiersRepository(mongoClient);
  const userFeatureOverridesRepository = new MongoDBUserFeatureOverridesRepository(mongoClient);
  const dynamicConfigRepository = new MongoDBDynamicConfigRepository(mongoClient);

  let stripe: Stripe;
  let stripeAdapter: StripeAdapter;
  try {
    const stripeKeyOverride = await dynamicConfigRepository.get(DynamicConfigKey.StripeKey);
    stripe = createStripeClient({
      secretKey: stripeKeyOverride ?? config.STRIPE_SECRET_KEY,
      appVersion: config.appVersion,
    });
    stripeAdapter = new StripeAdapter(stripe);
    await stripeAdapter.syncTaxRegistrations();
  } catch (error) {
    await mongoClient.close();
    throw error;
  }

  const stripeProvider = new StripeProvider(stripe);
  const paymentService = new PaymentService(
    stripe,
    productsRepository,
    stripeAdapter,
    tiersRepository,
    usersTiersRepository,
    stripeProvider,
  );
  const storageService = new StorageService(config, axios);
  const usersService = new UsersService(
    usersRepository,
    paymentService,
    displayBillingRepository,
    couponsRepository,
    usersCouponsRepository,
    config,
    axios,
  );
  const cacheService = new CacheService(config);
  const mailService = new MailService(config, axios);
  const tiersService = new TiersService(
    usersService,
    tiersRepository,
    usersTiersRepository,
    storageService,
    mailService,
  );
  const licenseCodesService = new LicenseCodesService({
    paymentService,
    usersService,
    licenseCodesRepository,
    stripeAdapter,
  });
  const objectStorageService = new ObjectStorageService(paymentService, config, axios);
  const userFeaturesOverridesService = new UserFeaturesOverridesService(usersService, userFeatureOverridesRepository);
  const productsService = new ProductsService(tiersService, usersService, userFeaturesOverridesService, stripeProvider);
  const healthService = new HealthService(mongoClient, cacheService);
  const preCreatedUserService = new PreCreatedUserService(createHttpClient(), config);
  const confirmationTokenService = new ConfirmationTokenService(cacheService, stripeAdapter);
  const klaviyoTrackingService = new KlaviyoTrackingService(config);

  const determineLifetimeConditions = new DetermineLifetimeConditions(paymentService, tiersService, stripeAdapter);
  const determineUserTier = new ResolvePlanToApply(paymentService, tiersService, stripeAdapter, stripeProvider);
  const applyUserTier = new ApplyUserTier(determineUserTier, tiersService, usersService, cacheService);
  const objectStorageWebhookHandler = new ObjectStorageWebhookHandler(objectStorageService, paymentService);
  const invoiceCompletedHandler = new InvoiceCompletedHandler({
    applyUserTier,
    objectStorageWebhookHandler,
    paymentService,
    tiersService,
    usersService,
    preCreatedUserService,
    stripeAdapter,
  });

  const closeConnections = async () => {
    await cacheService.close();
    await mongoClient.close();
  };

  return {
    config,
    stripe,
    stripeAdapter,
    stripeProvider,
    paymentService,
    storageService,
    usersService,
    cacheService,
    tiersService,
    licenseCodesService,
    objectStorageService,
    userFeaturesOverridesService,
    productsService,
    healthService,
    preCreatedUserService,
    confirmationTokenService,
    determineLifetimeConditions,
    determineUserTier,
    invoiceCompletedHandler,
    klaviyoTrackingService,
    routeGuards: createRouteGuards(config),
    closeConnections,
  };
}
