import React from 'react';
import MyRequestsView from '@/features/masterDataRequests/MyRequestsView';

export interface MyRequestsPageProps {
  /** Addition request opened from a notification or ?request= link (Feature 4b). */
  selectedAdditionRequestId?: string | null;
  clearSelectedAdditionRequestId?: () => void;
  additionRequestNonce?: number;
}

export const MyRequestsPage: React.FC<MyRequestsPageProps> = props => <MyRequestsView {...props} />;

export default MyRequestsPage;
