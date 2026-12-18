import { Service } from './Tier';
import { User } from './User';

export const FileVersioningFeature = 'fileVersioning';

export type OverridableFeature = Service | typeof FileVersioningFeature;

export interface UserFeatureOverride {
  enabled: boolean;
  updatedBy?: string;
  updatedAt?: Date;
}

export interface UserFeatureOverrides {
  userId: User['id'];
  featuresPerService: Partial<Record<OverridableFeature, UserFeatureOverride>>;
}
