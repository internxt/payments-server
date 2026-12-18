import { Service } from '../../../src/core/users/Tier';
import { BadRequestError, NotFoundError } from '../../../src/errors/Errors';
import { FileVersioningFeature } from '../../../src/core/users/UserFeatureOverrides';
import { getUser, newTier } from '../fixtures';
import { createTestServices } from '../helpers/services-factory';

const { usersService, userFeaturesOverridesService, userFeatureOverridesRepository, tiersRepository } =
  createTestServices();
describe('User Tier Override', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Insert or update the custom user features', () => {
    const performedBy = 'support@internxt.com';

    test('When the service is not allowed, then an error indicating so is thrown and nothing is stored', async () => {
      const upsertSpy = jest.spyOn(userFeatureOverridesRepository, 'upsert');

      await expect(
        userFeaturesOverridesService.upsertCustomUserFeatures({
          user: getUser(),
          feature: Service.Meet,
          enabled: true,
          performedBy,
        }),
      ).rejects.toThrow(BadRequestError);
      expect(upsertSpy).not.toHaveBeenCalled();
    });

    test.each([Service.Antivirus, Service.Backups, Service.Cleaner])(
      'When the service is %s, then it is stored for the user with who changed it and Drive is not called',
      async (feature) => {
        const user = getUser();
        const upsertSpy = jest.spyOn(userFeatureOverridesRepository, 'upsert').mockResolvedValue();
        const overrideDriveLimitSpy = jest.spyOn(usersService, 'overrideDriveLimit');

        await userFeaturesOverridesService.upsertCustomUserFeatures({ user, feature, enabled: true, performedBy });

        expect(upsertSpy).toHaveBeenCalledWith({
          userId: user.id,
          featuresPerService: {
            [feature]: { enabled: true, updatedBy: performedBy, updatedAt: expect.any(Date) },
          },
        });
        expect(overrideDriveLimitSpy).not.toHaveBeenCalled();
      },
    );

    test.each([
      [Service.Cli, true],
      [Service.Cli, false],
      [Service.rClone, true],
      [Service.rClone, false],
    ])('When the service is %s set to %s, then it is sent to Drive and stored', async (feature, enabled) => {
      const user = getUser();
      const upsertSpy = jest.spyOn(userFeatureOverridesRepository, 'upsert').mockResolvedValue();
      const overrideDriveLimitSpy = jest.spyOn(usersService, 'overrideDriveLimit').mockResolvedValue();

      await userFeaturesOverridesService.upsertCustomUserFeatures({ user, feature, enabled, performedBy });

      expect(overrideDriveLimitSpy).toHaveBeenCalledWith({ userUuid: user.uuid, feature, enabled });
      expect(upsertSpy).toHaveBeenCalledWith({
        userId: user.id,
        featuresPerService: {
          [feature]: { enabled, updatedBy: performedBy, updatedAt: expect.any(Date) },
        },
      });
    });

    test('When the service is already enabled, then it is sent to Drive again', async () => {
      const user = getUser();
      jest.spyOn(userFeatureOverridesRepository, 'findByUserId').mockResolvedValue({
        userId: user.id,
        featuresPerService: { [Service.Cli]: { enabled: true } },
      });
      jest.spyOn(userFeatureOverridesRepository, 'upsert').mockResolvedValue();
      const overrideDriveLimitSpy = jest.spyOn(usersService, 'overrideDriveLimit').mockResolvedValue();

      await userFeaturesOverridesService.upsertCustomUserFeatures({
        user,
        feature: Service.Cli,
        enabled: true,
        performedBy,
      });

      expect(overrideDriveLimitSpy).toHaveBeenCalledWith({ userUuid: user.uuid, feature: Service.Cli, enabled: true });
    });

    test('When who did it is not given, then it is not stored', async () => {
      const user = getUser();
      const upsertSpy = jest.spyOn(userFeatureOverridesRepository, 'upsert').mockResolvedValue();

      await userFeaturesOverridesService.upsertCustomUserFeatures({ user, feature: Service.Antivirus, enabled: true });

      expect(upsertSpy).toHaveBeenCalledWith({
        userId: user.id,
        featuresPerService: { [Service.Antivirus]: { enabled: true, updatedAt: expect.any(Date) } },
      });
    });

    test('When file versioning is enabled, then Drive gets the smallest tier with file versioning as reference', async () => {
      const user = getUser();
      const referenceTier = newTier();
      const findReferenceTierSpy = jest
        .spyOn(tiersRepository, 'findSmallestIndividualWithFileVersioning')
        .mockResolvedValue(referenceTier);
      const overrideDriveLimitSpy = jest.spyOn(usersService, 'overrideDriveLimit').mockResolvedValue();
      const upsertSpy = jest.spyOn(userFeatureOverridesRepository, 'upsert').mockResolvedValue();

      await userFeaturesOverridesService.upsertCustomUserFeatures({
        user,
        feature: FileVersioningFeature,
        enabled: true,
        performedBy,
      });

      expect(findReferenceTierSpy).toHaveBeenCalled();
      expect(overrideDriveLimitSpy).toHaveBeenCalledWith({
        userUuid: user.uuid,
        feature: FileVersioningFeature,
        enabled: true,
        referenceTierId: referenceTier.featuresPerService[Service.Drive].foreignTierId,
      });
      expect(upsertSpy).toHaveBeenCalledWith({
        userId: user.id,
        featuresPerService: {
          [FileVersioningFeature]: { enabled: true, updatedBy: performedBy, updatedAt: expect.any(Date) },
        },
      });
    });

    test('When file versioning is disabled, then Drive is told without a reference tier', async () => {
      const user = getUser();
      const findReferenceTierSpy = jest.spyOn(tiersRepository, 'findSmallestIndividualWithFileVersioning');
      const overrideDriveLimitSpy = jest.spyOn(usersService, 'overrideDriveLimit').mockResolvedValue();
      jest.spyOn(userFeatureOverridesRepository, 'upsert').mockResolvedValue();

      await userFeaturesOverridesService.upsertCustomUserFeatures({
        user,
        feature: FileVersioningFeature,
        enabled: false,
        performedBy,
      });

      expect(findReferenceTierSpy).not.toHaveBeenCalled();
      expect(overrideDriveLimitSpy).toHaveBeenCalledWith({
        userUuid: user.uuid,
        feature: FileVersioningFeature,
        enabled: false,
        referenceTierId: undefined,
      });
    });

    test('When file versioning is enabled and no tier has it, then an error is thrown and nothing is changed', async () => {
      jest.spyOn(tiersRepository, 'findSmallestIndividualWithFileVersioning').mockResolvedValue(null);
      const overrideDriveLimitSpy = jest.spyOn(usersService, 'overrideDriveLimit');
      const upsertSpy = jest.spyOn(userFeatureOverridesRepository, 'upsert');

      await expect(
        userFeaturesOverridesService.upsertCustomUserFeatures({
          user: getUser(),
          feature: FileVersioningFeature,
          enabled: true,
          performedBy,
        }),
      ).rejects.toThrow(NotFoundError);
      expect(overrideDriveLimitSpy).not.toHaveBeenCalled();
      expect(upsertSpy).not.toHaveBeenCalled();
    });

    test('When Drive fails, then the error is thrown and nothing is stored', async () => {
      const user = getUser();
      const driveError = new Error('Drive is down');
      jest.spyOn(usersService, 'overrideDriveLimit').mockRejectedValue(driveError);
      const upsertSpy = jest.spyOn(userFeatureOverridesRepository, 'upsert');

      await expect(
        userFeaturesOverridesService.upsertCustomUserFeatures({
          user,
          feature: Service.Cli,
          enabled: true,
          performedBy,
        }),
      ).rejects.toThrow(driveError);
      expect(upsertSpy).not.toHaveBeenCalled();
    });
  });

  describe('Get the custom user features', () => {
    test('When the user has custom features, then they are returned', async () => {
      const user = getUser();
      const mockedResponse = {
        userId: user.id,
        featuresPerService: {
          [Service.Antivirus]: { enabled: true },
          [Service.Backups]: { enabled: true },
        },
      };
      const findSpy = jest.spyOn(userFeatureOverridesRepository, 'findByUserId').mockResolvedValue(mockedResponse);

      const customUserFeatures = await userFeaturesOverridesService.getCustomUserFeatures(user.id);

      expect(findSpy).toHaveBeenCalledWith(user.id);
      expect(customUserFeatures).toStrictEqual(mockedResponse);
    });

    test('When the user does not have custom features, then nothing is returned', async () => {
      jest.spyOn(userFeatureOverridesRepository, 'findByUserId').mockResolvedValue(null);

      const customUserFeatures = await userFeaturesOverridesService.getCustomUserFeatures(getUser().id);

      expect(customUserFeatures).toBeNull();
    });
  });
});
