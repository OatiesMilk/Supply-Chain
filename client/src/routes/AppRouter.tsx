import React, { Suspense } from 'react';
import { lazyPage } from './lazyPage';

import {
  DeliveryRecord,
  UserRole,
  OutputActionConfig,
  OutputActionTrigger,
} from '@/types';
import {
  ApiCompany,
  ApiCustomer,
  ApiSupplier,
  ApiSku,
  ApiDriver,
  ApiDashboardStats,
} from '@/api';
import { CATEGORY_SCREENS, isDriverScreen } from './screenRouting';
import { DashboardFilterId } from '@/utils/dashboardFilters';
import { DATA_SAMPLER_ENABLED } from '@/utils/developmentTools';

const DashboardPage = lazyPage(() => import('@/pages/DashboardPage'));
const DeliveriesPage = lazyPage(() => import('@/pages/DeliveriesPage'));
const AccountingCollectionPage = lazyPage(() => import('@/pages/AccountingCollectionPage'));
const InventoryPage = lazyPage(() => import('@/pages/InventoryPage'));
const CustomersPage = lazyPage(() => import('@/pages/CustomersPage'));
const SuppliersPage = lazyPage(() => import('@/pages/SuppliersPage'));
const DriversPage = lazyPage(() => import('@/pages/DriversPage'), { gateData: false });
const CalendarPage = lazyPage(() => import('@/pages/CalendarPage'));
const TransactionCenterPage = lazyPage(() => import('@/pages/TransactionCenterPage'));
const AdminPage = lazyPage(() => import('@/pages/AdminPage'));
const DataSamplerPage = DATA_SAMPLER_ENABLED ? lazyPage(() => import('@/pages/DataSamplerPage')) : null;
const StatisticalReportsPage = lazyPage(() => import('@/pages/StatisticalReportsPage'));
const AccountManagerDirectoryPage = lazyPage(() => import('@/pages/AccountManagerDirectoryPage'));
const MainView = lazyPage(() => import('@/pages/MainView'));
// Owns its own queries, so it never waits on the shared page data.
const MyRequestsPage = lazyPage(() => import('@/pages/MyRequestsPage'), { gateData: false });

export interface AppRouterProps {
  currentScreen: string;
  deliveryRecords: DeliveryRecord[];
  companies: ApiCompany[];
  customers: ApiCustomer[];
  suppliers: ApiSupplier[];
  products: ApiSku[];
  managedDrivers: ApiDriver[];
  dashboardStats: ApiDashboardStats | null;
  currentUserRole: UserRole;
  currentUserName: string;
  effectiveScreens: Set<string>;
  canAccess: (screen: string) => boolean;
  handleNavigate: (screen: string, item_id?: string, dashboardFilterId?: DashboardFilterId) => void;
  handleCreateRecord: (data: Omit<DeliveryRecord, 'id' | 'created_by' | 'created_at' | 'modified_by' | 'modified_at' | 'email_notification_sent'>) => Promise<DeliveryRecord>;
  handleUpdateRecord: (id: string, updates: Partial<DeliveryRecord>) => Promise<void>;
  handleVerifyCollection: (id: string) => Promise<void>;
  outputActionConfigs: Record<OutputActionTrigger, OutputActionConfig>;
  handleUpdateOutputActionConfig: (trigger: OutputActionTrigger, patch: Partial<OutputActionConfig>) => void;
  selectedRecordId: string | null;
  setSelectedRecordId: (id: string | null) => void;
  dashboardFilterId: DashboardFilterId | null;
  clearDashboardFilter: () => void;
  selectedProductId: string | null;
  setSelectedProductId: (id: string | null) => void;
  /** Addition request opened from a notification or ?request= link (Feature 4b). */
  selectedAdditionRequestId?: string | null;
  clearSelectedAdditionRequestId?: () => void;
  /** Bumped on every request navigation (same request again included). */
  additionRequestNonce?: number;
  handleCreateCustomer: (data: any) => Promise<void>;
  handleCreateSupplier: (data: any) => Promise<void>;
  handleCreateDriver: (data: any) => Promise<void>;
  handleUpdateDriver: (id: string, data: any) => Promise<void>;
  handleDeleteDriver: (id: string) => Promise<void>;
  refreshData: () => Promise<void>;
}

export const AppRouter: React.FC<AppRouterProps> = ({
  currentScreen,
  deliveryRecords,
  companies,
  customers,
  suppliers,
  products,
  managedDrivers,
  dashboardStats,
  currentUserRole,
  currentUserName,
  effectiveScreens,
  canAccess,
  handleNavigate,
  handleCreateRecord,
  handleUpdateRecord,
  handleVerifyCollection,
  outputActionConfigs,
  handleUpdateOutputActionConfig,
  selectedRecordId,
  setSelectedRecordId,
  dashboardFilterId,
  clearDashboardFilter,
  selectedProductId,
  setSelectedProductId,
  selectedAdditionRequestId = null,
  clearSelectedAdditionRequestId = () => {},
  additionRequestNonce = 0,
  handleCreateCustomer,
  handleCreateSupplier,
  handleCreateDriver,
  handleUpdateDriver,
  handleDeleteDriver,
  refreshData,
}) => {
  // Check access before mounting a page or running its protected data requests.
  if ((currentScreen === 'data_sampler' && !DATA_SAMPLER_ENABLED) || !canAccess(currentScreen)) {
    return <div role="status" className="text-center py-12 text-slate-500">This page is not available for your account.</div>;
  }

  const renderContent = () => {
    // Special case: Accounting Collection has custom verification workflow
    if (currentScreen === 'accounting_collection') {
    return (
      <AccountingCollectionPage
        records={deliveryRecords}
        companies={companies}
        currentUserRole={currentUserRole}
        currentUserName={currentUserName}
        onCreateRecord={handleCreateRecord}
        onUpdateRecord={handleUpdateRecord}
        onVerifyCollection={handleVerifyCollection}
        selectedRecordIdFromDashboard={selectedRecordId}
        clearSelectedRecordId={() => setSelectedRecordId(null)}
        dashboardFilterId={dashboardFilterId}
        clearDashboardFilter={clearDashboardFilter}
      />
    );
  }

  // Delivery operational views
  if (CATEGORY_SCREENS[currentScreen]) {
    const category = CATEGORY_SCREENS[currentScreen];
    return (
      <DeliveriesPage
        category={category}
        records={deliveryRecords}
        companies={companies}
        currentUserRole={currentUserRole}
        currentUserName={currentUserName}
        onCreateRecord={handleCreateRecord}
        onUpdateRecord={handleUpdateRecord}
        onVerifyCollection={handleVerifyCollection}
        outputActionConfigs={outputActionConfigs}
        onUpdateOutputActionConfig={handleUpdateOutputActionConfig}
        selectedRecordIdFromDashboard={selectedRecordId}
        clearSelectedRecordId={() => setSelectedRecordId(null)}
        dashboardFilterId={dashboardFilterId}
        clearDashboardFilter={clearDashboardFilter}
        onRefresh={refreshData}
      />
    );
  }

  // General screens
  switch (currentScreen) {
    case 'dashboard':
      return (
        <DashboardPage
          products={products}
          deliveryRecords={deliveryRecords}
          dashboardStats={dashboardStats}
          onNavigate={handleNavigate}
          currentUserRole={currentUserRole}
          onRefresh={refreshData}
        />
      );

    case 'inventory':
      return (
        <InventoryPage
          skus={products}
          currentUserRole={currentUserRole}
          currentUserName={currentUserName}
          onRefresh={refreshData}
          selectedProductIdFromDashboard={selectedProductId}
          clearSelectedProductId={() => setSelectedProductId(null)}
        />
      );

    case 'driver':
    case 'driver_board':
    case 'driver_manager':
      return (
        <DriversPage
          activeScreen={currentScreen}
          canAccess={canAccess}
          records={deliveryRecords}
          onUpdateRecord={handleUpdateRecord}
          currentUserName={currentUserName}
          currentUserRole={currentUserRole}
          outputActionConfigs={outputActionConfigs}
          onNavigate={handleNavigate}
          drivers={managedDrivers}
          onCreateDriver={handleCreateDriver}
          onUpdateDriver={handleUpdateDriver}
          onDeleteDriver={handleDeleteDriver}
        />
      );

    case 'suppliers':
      return (
        <SuppliersPage
          suppliers={suppliers}
          deliveryRecords={deliveryRecords}
          currentUserRole={currentUserRole}
          currentUserName={currentUserName}
          onCreateSupplier={handleCreateSupplier}
        />
      );

    case 'my_requests':
      return <MyRequestsPage selectedAdditionRequestId={selectedAdditionRequestId} clearSelectedAdditionRequestId={clearSelectedAdditionRequestId}
        additionRequestNonce={additionRequestNonce} />;

    case 'customers':
      return (
        <CustomersPage
          customers={customers}
          currentUserRole={currentUserRole}
          currentUserName={currentUserName}
          onCreateCustomer={handleCreateCustomer}
        />
      );

    case 'transactions':
      return (
        <TransactionCenterPage
          currentUserRole={currentUserRole}
          currentUserName={currentUserName}
          dashboardFilterId={dashboardFilterId}
          clearDashboardFilter={clearDashboardFilter}
        />
      );

    case 'admin':
      return <AdminPage dashboardFilterId={dashboardFilterId} clearDashboardFilter={clearDashboardFilter}
        selectedAdditionRequestId={selectedAdditionRequestId} clearSelectedAdditionRequestId={clearSelectedAdditionRequestId} />;

    case 'main':
      return (
        <MainView
          records={deliveryRecords}
          currentUserRole={currentUserRole}
          currentUserName={currentUserName}
          onNavigate={handleNavigate}
          companies={companies}
          onCreateRecord={handleCreateRecord}
          effectiveScreens={effectiveScreens}
          dashboardFilterId={dashboardFilterId}
          clearDashboardFilter={clearDashboardFilter}
        />
      );

    case 'data_sampler':
      if (!DataSamplerPage) return null;
      return (
        <DataSamplerPage
          companies={companies}
          currentUserName={currentUserName}
          onRefresh={refreshData}
        />
      );

    case 'calendar':
      return (
        <CalendarPage
          records={deliveryRecords}
          onNavigate={handleNavigate}
        />
      );

    case 'statistical_reports':
      return (
        <StatisticalReportsPage
          currentUserName={currentUserName}
          currentUserRole={currentUserRole}
        />
      );

    case 'am_directory':
      return (
        <AccountManagerDirectoryPage
          records={deliveryRecords}
          onNavigate={handleNavigate}
          canAccess={canAccess('am_directory')}
        />
      );

    default:
      return <div className="text-center py-12 text-slate-500 font-semibold">View Not Found</div>;
    }
  };

  return (
    <Suspense key={isDriverScreen(currentScreen) ? 'drivers' : currentScreen}
      fallback={
        <div role="status" aria-live="polite" className="flex items-center justify-center py-24 text-slate-500">
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 border-3 border-sky-600 border-t-transparent rounded-full animate-spin" />
            <span className="text-sm font-medium text-slate-600">Loading view…</span>
          </div>
        </div>
      }
    >
      {renderContent()}
    </Suspense>
  );
};

export default AppRouter;
