import { UserFeatureOverridesRepository } from '../core/users/MongoDBUserFeatureOverridesRepository';
import { Service } from '../core/users/Tier';
import { User } from '../core/users/User';
import { UserFeatureOverrides } from '../core/users/UserFeatureOverrides';
import { BadRequestError } from '../errors/Errors';
import { UsersService } from './users.service';

export class UserFeaturesOverridesService {
  constructor(
    private readonly usersService: UsersService,
    private readonly userFeatureOverridesRepository: UserFeatureOverridesRepository,
  ) {}

  async upsertCustomUserFeatures({
    user,
    feature,
    enabled,
    performedBy,
  }: {
    user: User;
    feature: Service;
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

      default:
        throw new BadRequestError(
          `Service ${feature} is not supported. Try with one of the following: antivirus, backups, cleaner, cli, rclone`,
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
