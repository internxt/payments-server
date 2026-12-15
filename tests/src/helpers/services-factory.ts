import Stripe from 'stripe';
import axios, { AxiosInstance } from 'axios';
import { TiersService } from '../../../src/services/tiers.service';
import { PaymentService } from '../../../src/services/payment.service';
import { UsersService } from '../../../src/services/users.service';
import { StorageService } from '../../../src/services/storage.service';
import { ObjectStorageService } from '../../../src/services/objectStorage.service';
import { MailService } from '../../../src/services/mail.service';
import { ProductsService } from '../../../src/services/products.service';
import { LicenseCodesService } from '../../../src/services/licenseCodes.service';
import CacheService from '../../../src/services/cache.service';
import { TiersRepository } from '../../../src/core/users/MongoDBTiersRepository';
import { UsersRepository } from '../../../src/core/users/UsersRepository';
import { DisplayBillingRepository } from '../../../src/core/users/MongoDBDisplayBillingRepository';
import { CouponsRepository } from '../../../src/core/coupons/CouponsRepository';
import { UsersTiersRepository } from '../../../src/core/users/MongoDBUsersTiersRepository';
import { ProductsRepository } from '../../../src/core/users/ProductsRepository';
import { LicenseCodesRepository } from '../../../src/core/users/LicenseCodeRepository';
import { UsersCouponsRepository } from '../../../src/core/coupons/UsersCouponsRepository';
import testFactory from '../utils/factory';
import { loadConfig } from '../../../src/config';
import { ApplyUserTier } from '../../../src/core/users/ApplyUserTier';
import { DetermineLifetimeConditions } from '../../../src/core/users/DetermineLifetimeConditions';
import { ResolvePlanToApply } from '../../../src/core/users/ResolvePlanToApply';
import { ObjectStorageWebhookHandler } from '../../../src/webhooks/events/ObjectStorageWebhookHandler';
import { InvoiceCompletedHandler } from '../../../src/webhooks/events/invoices/InvoiceCompletedHandler';
import { UserFeatureOverridesRepository } from '../../../src/core/users/MongoDBUserFeatureOverridesRepository';
import { UserFeaturesOverridesService } from '../../../src/services/userFeaturesOverride.service';
import { KlaviyoTrackingService } from '../../../src/services/klaviyo.service';
import { PreCreatedUserService } from '../../../src/services/preCreatedUser.service';
import { createHttpClient } from '../../../src/infrastructure/http/httpClient';
import { StripeAdapter } from '../../../src/infrastructure/adapters/stripe.adapter';
import { createStripeClient } from '../../../src/app/integrations/stripe/client';
import { StripeProvider } from '../../../src/app/integrations/stripe/provider';

const config = loadConfig();

export interface TestServices {
  stripe: Stripe;
  stripeAdapter: StripeAdapter;
  stripeProvider: StripeProvider;
  tiersService: TiersService;
  paymentService: PaymentService;
  usersService: UsersService;
  storageService: StorageService;
  objectStorageService: ObjectStorageService;
  mailService: MailService;
  productsService: ProductsService;
  licenseCodesService: LicenseCodesService;
  cacheService: CacheService;
  determineLifetimeConditions: DetermineLifetimeConditions;
  applyUserTier: ApplyUserTier;
  resolvePlanToApply: ResolvePlanToApply;
  objectStorageWebhookHandler: ObjectStorageWebhookHandler;
  invoiceCompletedHandler: InvoiceCompletedHandler;
  userFeaturesOverridesService: UserFeaturesOverridesService;
  klaviyoTrackingService: KlaviyoTrackingService;
  preCreatedUserService: PreCreatedUserService;
}

export interface TestRepositories {
  tiersRepository: TiersRepository;
  usersRepository: UsersRepository;
  displayBillingRepository: DisplayBillingRepository;
  couponsRepository: CouponsRepository;
  usersCouponsRepository: UsersCouponsRepository;
  usersTiersRepository: UsersTiersRepository;
  productsRepository: ProductsRepository;
  licenseCodesRepository: LicenseCodesRepository;
  userFeatureOverridesRepository: UserFeatureOverridesRepository;
}

export interface TestServiceOverrides {
  stripe?: any;
  httpClient?: AxiosInstance;
}

const createRepositories = (): TestRepositories => ({
  tiersRepository: testFactory.getTiersRepository(),
  usersRepository: testFactory.getUsersRepositoryForTest(),
  displayBillingRepository: {} as DisplayBillingRepository,
  couponsRepository: testFactory.getCouponsRepositoryForTest(),
  usersCouponsRepository: testFactory.getUsersCouponsRepositoryForTest(),
  usersTiersRepository: testFactory.getUsersTiersRepository(),
  productsRepository: testFactory.getProductsRepositoryForTest(),
  licenseCodesRepository: testFactory.getLicenseCodesRepositoryForTest(),
  userFeatureOverridesRepository: testFactory.getUserFeaturesOverridesRepositoryForTest(),
});

export const createTestServices = (overrides: TestServiceOverrides = {}): TestServices & TestRepositories => {
  const repositories = createRepositories();

  const stripe =
    overrides.stripe ?? createStripeClient({ secretKey: config.STRIPE_SECRET_KEY, appVersion: config.appVersion });
  const stripeAdapter = new StripeAdapter(stripe);
  const stripeProvider = new StripeProvider(stripe);
  const paymentService = new PaymentService(
    stripe,
    repositories.productsRepository,
    stripeAdapter,
    repositories.tiersRepository,
    repositories.usersTiersRepository,
    stripeProvider,
  );
  const storageService = new StorageService(config, axios);
  const usersService = new UsersService(
    repositories.usersRepository,
    paymentService,
    repositories.displayBillingRepository,
    repositories.couponsRepository,
    repositories.usersCouponsRepository,
    config,
    axios,
  );
  const cacheService = new CacheService(config);
  const mailService = new MailService(config, axios);
  const tiersService = new TiersService(
    usersService,
    repositories.tiersRepository,
    repositories.usersTiersRepository,
    storageService,
    mailService,
  );
  const licenseCodesService = new LicenseCodesService({
    paymentService,
    usersService,
    licenseCodesRepository: repositories.licenseCodesRepository,
    stripeAdapter,
  });
  const objectStorageService = new ObjectStorageService(paymentService, config, axios);
  const determineLifetimeConditions = new DetermineLifetimeConditions(paymentService, tiersService, stripeAdapter);
  const resolvePlanToApply = new ResolvePlanToApply(paymentService, tiersService, stripeAdapter, stripeProvider);
  const applyUserTier = new ApplyUserTier(resolvePlanToApply, tiersService, usersService, cacheService);
  const objectStorageWebhookHandler = new ObjectStorageWebhookHandler(objectStorageService, paymentService);
  const preCreatedUserService = new PreCreatedUserService(overrides.httpClient ?? createHttpClient(), config);
  const invoiceCompletedHandler = new InvoiceCompletedHandler({
    applyUserTier,
    objectStorageWebhookHandler,
    paymentService,
    tiersService,
    usersService,
    preCreatedUserService,
    stripeAdapter,
  });
  const userFeaturesOverridesService = new UserFeaturesOverridesService(
    usersService,
    repositories.userFeatureOverridesRepository,
  );
  const productsService = new ProductsService(tiersService, usersService, userFeaturesOverridesService, stripeProvider);
  const klaviyoTrackingService = new KlaviyoTrackingService(config);

  return {
    stripe,
    stripeAdapter,
    stripeProvider,
    tiersService,
    paymentService,
    usersService,
    storageService,
    objectStorageService,
    mailService,
    productsService,
    licenseCodesService,
    cacheService,
    determineLifetimeConditions,
    applyUserTier,
    resolvePlanToApply,
    objectStorageWebhookHandler,
    invoiceCompletedHandler,
    userFeaturesOverridesService,
    klaviyoTrackingService,
    preCreatedUserService,
    ...repositories,
  };
};
