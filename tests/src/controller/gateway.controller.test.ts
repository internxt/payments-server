import { FastifyInstance } from 'fastify';
import { closeServerAndDatabase, initializeServerAndDatabase } from '../utils/initializeServer';
import { getUser, getValidGatewayToken } from '../fixtures';
import { UsersService } from '../../../src/services/users.service';
import { UserFeaturesOverridesService } from '../../../src/services/userFeaturesOverride.service';
import CacheService from '../../../src/services/cache.service';
import { UserNotFoundError } from '../../../src/errors/PaymentErrors';
import { LicenseCodeAlreadyAppliedError, LicenseCodesService } from '../../../src/services/licenseCodes.service';
import { InvalidLicenseCodeError } from '../../../src/errors/LicenseCodeErrors';

let app: FastifyInstance;

beforeAll(async () => {
  app = await initializeServerAndDatabase();
});

beforeEach(() => {
  jest.clearAllMocks();
});

afterAll(async () => {
  await closeServerAndDatabase();
});

describe('Gateway endpoints', () => {
  describe('Activating a feature/product', () => {
    test('When a feature is passed, then it is activated for the user and the user tier cache is cleared', async () => {
      const mockedUser = getUser();
      const feature = 'antivirus';
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
      const upsertCustomUserFeaturesSpy = jest
        .spyOn(UserFeaturesOverridesService.prototype, 'upsertCustomUserFeatures')
        .mockResolvedValue();
      const clearUserTierSpy = jest.spyOn(CacheService.prototype, 'clearUserTier').mockResolvedValue();

      const response = await app.inject({
        path: '/gateway/activate',
        method: 'POST',
        body: { userUuid: mockedUser.uuid, feature },
        headers: { Authorization: `Bearer ${getValidGatewayToken()}` },
      });

      expect(response.statusCode).toBe(204);
      expect(upsertCustomUserFeaturesSpy).toHaveBeenCalledWith({ user: mockedUser, feature, enabled: true });
      expect(clearUserTierSpy).toHaveBeenCalledWith(mockedUser.uuid);
    });

    test('When the user was not found, then an error indicating so is thrown', async () => {
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockRejectedValue(new UserNotFoundError());

      const response = await app.inject({
        path: '/gateway/activate',
        method: 'POST',
        body: { userUuid: getUser().uuid, feature: 'cli' },
        headers: { Authorization: `Bearer ${getValidGatewayToken()}` },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe('Setting a feature override for a user', () => {
    const performedBy = 'support@internxt.com';

    test('When the feature is file versioning, then it is accepted', async () => {
      const mockedUser = getUser();
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
      const upsertCustomUserFeaturesSpy = jest
        .spyOn(UserFeaturesOverridesService.prototype, 'upsertCustomUserFeatures')
        .mockResolvedValue();
      jest.spyOn(CacheService.prototype, 'clearUserTier').mockResolvedValue();

      const response = await app.inject({
        path: `/gateway/users/${mockedUser.uuid}/overrides`,
        method: 'POST',
        body: { feature: 'fileVersioning', enabled: true, performedBy },
        headers: { Authorization: `Bearer ${getValidGatewayToken()}` },
      });

      expect(response.statusCode).toBe(204);
      expect(upsertCustomUserFeaturesSpy).toHaveBeenCalledWith({
        user: mockedUser,
        feature: 'fileVersioning',
        enabled: true,
        performedBy,
      });
    });

    test.each([true, false])(
      'When the feature is set to %s, then it is stored with who did it and the user tier cache is cleared',
      async (enabled) => {
        const mockedUser = getUser();
        jest.spyOn(UsersService.prototype, 'findUserByUuid').mockResolvedValue(mockedUser);
        const upsertCustomUserFeaturesSpy = jest
          .spyOn(UserFeaturesOverridesService.prototype, 'upsertCustomUserFeatures')
          .mockResolvedValue();
        const clearUserTierSpy = jest.spyOn(CacheService.prototype, 'clearUserTier').mockResolvedValue();

        const response = await app.inject({
          path: `/gateway/users/${mockedUser.uuid}/overrides`,
          method: 'POST',
          body: { feature: 'cli', enabled, performedBy },
          headers: { Authorization: `Bearer ${getValidGatewayToken()}` },
        });

        expect(response.statusCode).toBe(204);
        expect(upsertCustomUserFeaturesSpy).toHaveBeenCalledWith({
          user: mockedUser,
          feature: 'cli',
          enabled,
          performedBy,
        });
        expect(clearUserTierSpy).toHaveBeenCalledWith(mockedUser.uuid);
      },
    );

    test.each([
      ['the feature is not allowed', 'meet', { enabled: true, performedBy }],
      ['enabled is missing', 'cli', { performedBy }],
      ['who did it is missing', 'cli', { enabled: true }],
      ['who did it is not an email', 'cli', { enabled: true, performedBy: '$userId' }],
    ])('When %s, then a bad request error is thrown', async (_, feature, fields) => {
      const upsertCustomUserFeaturesSpy = jest.spyOn(
        UserFeaturesOverridesService.prototype,
        'upsertCustomUserFeatures',
      );

      const response = await app.inject({
        path: `/gateway/users/${getUser().uuid}/overrides`,
        method: 'POST',
        body: { feature, ...fields },
        headers: { Authorization: `Bearer ${getValidGatewayToken()}` },
      });

      expect(response.statusCode).toBe(400);
      expect(upsertCustomUserFeaturesSpy).not.toHaveBeenCalled();
    });

    test('When the user was not found, then an error indicating so is thrown', async () => {
      jest.spyOn(UsersService.prototype, 'findUserByUuid').mockRejectedValue(new UserNotFoundError());
      const upsertCustomUserFeaturesSpy = jest.spyOn(
        UserFeaturesOverridesService.prototype,
        'upsertCustomUserFeatures',
      );

      const response = await app.inject({
        path: `/gateway/users/${getUser().uuid}/overrides`,
        method: 'POST',
        body: { feature: 'cli', enabled: true, performedBy },
        headers: { Authorization: `Bearer ${getValidGatewayToken()}` },
      });

      expect(response.statusCode).toBe(404);
      expect(upsertCustomUserFeaturesSpy).not.toHaveBeenCalled();
    });

    test('When the request has no gateway token, then an unauthorized error is thrown', async () => {
      const response = await app.inject({
        path: `/gateway/users/${getUser().uuid}/overrides`,
        method: 'POST',
        body: { feature: 'cli', enabled: true, performedBy },
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe('Checking if a given license code has been redeemed', () => {
    test('When the license code is redeemed, then it should indicates that it is not available', async () => {
      const licenseCodeRedeemedError = new LicenseCodeAlreadyAppliedError();
      const mockedGatewayToken = getValidGatewayToken();
      const code = 'test-code';
      const provider = 'EXAMPLE';

      const userSpy = jest
        .spyOn(LicenseCodesService.prototype, 'isLicenseCodeAvailable')
        .mockRejectedValue(licenseCodeRedeemedError);

      const response = await app.inject({
        path: '/gateway/is-unique-code-available',
        method: 'GET',
        query: {
          code,
          provider,
        },
        headers: {
          Authorization: `Bearer ${mockedGatewayToken}`,
        },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual({ available: false });
      expect(responseBody.available).toBeFalsy();
      expect(userSpy).toHaveBeenCalledWith(code, provider);
    });

    test('When the license code is not redeemed, then it should indicates that it is available', async () => {
      const mockedGatewayToken = getValidGatewayToken();
      const code = 'test-code';
      const provider = 'EXAMPLE';

      const userSpy = jest.spyOn(LicenseCodesService.prototype, 'isLicenseCodeAvailable').mockResolvedValue(true);

      const response = await app.inject({
        path: '/gateway/is-unique-code-available',
        method: 'GET',
        query: {
          code,
          provider,
        },
        headers: {
          Authorization: `Bearer ${mockedGatewayToken}`,
        },
      });

      const responseBody = response.json();

      expect(response.statusCode).toBe(200);
      expect(responseBody).toStrictEqual({ available: true });
      expect(responseBody.available).toBeTruthy();
      expect(userSpy).toHaveBeenCalledWith(code, provider);
    });

    test('When the license code does not exist, then an error indicating so is thrown', async () => {
      const notFoundError = new InvalidLicenseCodeError();
      const mockedGatewayToken = getValidGatewayToken();
      const code = 'test-code';
      const provider = 'EXAMPLE';

      jest.spyOn(LicenseCodesService.prototype, 'isLicenseCodeAvailable').mockRejectedValue(notFoundError);

      const response = await app.inject({
        path: '/gateway/is-unique-code-available',
        method: 'GET',
        query: {
          code,
          provider,
        },
        headers: {
          Authorization: `Bearer ${mockedGatewayToken}`,
        },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe('Reactivating a license cod3', () => {
    test('When the license code is reactivated, then it should be done successfully', async () => {
      const mockedGatewayToken = getValidGatewayToken();
      const code = 'test-code';

      jest.spyOn(LicenseCodesService.prototype, 'reactivateLicenseCode').mockResolvedValue();

      const response = await app.inject({
        path: '/gateway/reactivate-license-code',
        method: 'POST',
        body: {
          code,
        },
        headers: {
          Authorization: `Bearer ${mockedGatewayToken}`,
        },
      });

      expect(response.statusCode).toBe(200);
    });
  });
});
