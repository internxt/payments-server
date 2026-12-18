import { TiersRepository } from '../core/users/MongoDBTiersRepository';
import { UserFeatureOverridesRepository } from '../core/users/MongoDBUserFeatureOverridesRepository';
import { Service } from '../core/users/Tier';
import { User } from '../core/users/User';
import { FileVersioningFeature, OverridableFeature, UserFeatureOverrides } from '../core/users/UserFeatureOverrides';
import { BadRequestError, NotFoundError } from '../errors/Errors';
import { UsersService } from './users.service';

export class UserFeaturesOverridesService {
  constructor(
    private readonly usersService: UsersService,
    private readonly userFeatureOverridesRepository: UserFeatureOverridesRepository,
    private readonly tiersRepository: TiersRepository,
  ) {}

  async upsertCustomUserFeatures({
    user,
    feature,
    enabled,
    performedBy,
  }: {
    user: User;
    feature: OverridableFeature;
    enabled: boolean;
    performedBy?: string;
  }) {
    switch (feature) {
      case Service.Antivirus:
      case Service.Backups:
      case Service.Cleaner:
        break;

      case Service.Cli:
      case Service.rClone:
        await this.usersService.overrideDriveLimit({ userUuid: user.uuid, feature, enabled });
        break;

      case FileVersioningFeature: {
        const referenceTier = enabled ? await this.tiersRepository.findSmallestIndividualWithFileVersioning() : null;
        if (enabled && !referenceTier) {
          throw new NotFoundError('There is no tier with file versioning to use as reference');
        }

        await this.usersService.overrideDriveLimit({
          userUuid: user.uuid,
          feature,
          enabled,
          referenceTierId: referenceTier?.featuresPerService[Service.Drive].foreignTierId,
        });
        break;
      }

      default:
        throw new BadRequestError(
          `Service ${feature} is not supported. Try with one of the following: antivirus, backups, cleaner, cli, rclone, fileVersioning`,
        );
    }

    await this.userFeatureOverridesRepository.upsert({
      userId: user.id,
      featuresPerService: {
        [feature]: { enabled, ...(performedBy && { updatedBy: performedBy }), updatedAt: new Date() },
      },
    });
  }

  async getCustomUserFeatures(userId: User['id']): Promise<UserFeatureOverrides | null> {
    return this.userFeatureOverridesRepository.findByUserId(userId);
  }
}
