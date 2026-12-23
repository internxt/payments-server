import { Service } from './Tier';
import { User } from './User';

export interface UserFeatureOverride {
  enabled: boolean;
  updatedBy?: string;
  updatedAt?: Date;
}

export interface UserFeatureOverrides {
  userId: User['id'];
  featuresPerService: Partial<Record<Service, UserFeatureOverride>>;
}
