import { lazy, Suspense, useEffect } from "react";
import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BrandAuthProvider } from "@/contexts/BrandAuthContext";
import { AdminAuthProvider, useAdminAuth } from "@/contexts/AdminAuthContext";
import { CreatorAuthProvider } from "@/contexts/CreatorAuthContext";
import { queryClient } from "@/lib/queryClient";
import TopProgressBar from "@/components/TopProgressBar";
import PageLoader from "@/components/PageLoader";
import ScrollToTop from "@/components/ScrollToTop";
import PixelPageViews from "@/components/PixelPageViews";
import DataLayerPageViews from "@/components/DataLayerPageViews";
import AdminProtectedRoute from "@/components/AdminProtectedRoute";
import { InstallPrompt } from "@/components/InstallPrompt";
import { BrandFcmAutoRegister, CreatorFcmAutoRegister } from "@/components/FcmAutoRegister";

const LandingPage = lazy(() => import("@/pages/LandingPage"));
const AdminDashboard = lazy(() => import("@/pages/AdminDashboard"));
const AdminLogin = lazy(() => import("@/pages/AdminLogin"));
const AdminLandingEditor = lazy(() => import("@/pages/AdminLandingEditor"));
const AdminBrandOnboarding = lazy(() => import("@/pages/AdminBrandOnboarding"));
const AdminCreditsManagement = lazy(() => import("@/pages/AdminCreditsManagement"));
const AdminCategories = lazy(() => import("@/pages/AdminCategories"));
const AdminLegalPages = lazy(() => import("@/pages/AdminLegalPages"));
const AdminCreatorOnboarding = lazy(() => import("@/pages/AdminCreatorOnboarding"));
const AdminCreatorInvites = lazy(() => import("@/pages/AdminCreatorInvites"));
const AdminPricing = lazy(() => import("@/pages/AdminPricing"));
const TermsAndConditions = lazy(() => import("@/pages/TermsAndConditions"));
const PrivacyPolicy = lazy(() => import("@/pages/PrivacyPolicy"));
const AboutUsPage = lazy(() => import("@/pages/AboutUs"));
const AdminAboutUs = lazy(() => import("@/pages/AdminAboutUs"));
const BrandSignup = lazy(() => import("@/pages/BrandSignup"));
const BrandLogin = lazy(() => import("@/pages/BrandLogin"));
const ForgotPasswordBrand = lazy(() => import("@/pages/ForgotPasswordBrand"));
const ForgotPasswordCreator = lazy(() => import("@/pages/ForgotPasswordCreator"));
const ResetPassword = lazy(() => import("@/pages/ResetPassword"));
const BrandHome = lazy(() => import("@/pages/BrandHome"));
const BrandProfile = lazy(() => import("@/pages/BrandProfile"));
const BrandSearch = lazy(() => import("@/pages/BrandSearch"));
const BrandCredits = lazy(() => import("@/pages/BrandCredits"));
const BrandCreatorProfile = lazy(() => import("@/pages/BrandCreatorProfile"));
const SuccessStory = lazy(() => import("@/pages/SuccessStory"));
const BrandMatchmaking = lazy(() => import("@/pages/BrandMatchmaking"));
const BrandMatchmakingResults = lazy(() => import("@/pages/BrandMatchmakingResults"));
const AdminMatchmaking = lazy(() => import("@/pages/AdminMatchmaking"));
const BrandCampaigns = lazy(() => import("@/pages/BrandCampaigns"));
const BrandCreateCampaign = lazy(() => import("@/pages/BrandCreateCampaign"));
const BrandCreateBarter = lazy(() => import("@/pages/BrandCreateBarter"));
const BrandCampaignDetail = lazy(() => import("@/pages/BrandCampaignDetail"));
const BrandBarterDetail = lazy(() => import("@/pages/BrandBarterDetail"));
const CreatorCampaigns = lazy(() => import("@/pages/CreatorCampaigns"));
const CreatorCampaignDetail = lazy(() => import("@/pages/CreatorCampaignDetail"));
const AdminCampaignsPage = lazy(() => import("@/pages/AdminCampaigns"));
const AdminBarterPage = lazy(() => import("@/pages/AdminBarter"));
const AdminPlatformSettings = lazy(() => import("@/pages/AdminPlatformSettings"));
const AdminOnboardingTour = lazy(() => import("@/pages/AdminOnboardingTour"));
const AdminLeads = lazy(() => import("@/pages/AdminLeads"));
const AdminCampaignSettings = lazy(() => import("@/pages/AdminCampaignSettings"));
const AdminDealSettings = lazy(() => import("@/pages/AdminDealSettings"));
const AdminCampaignManagement = lazy(() => import("@/pages/AdminCampaignManagement"));
const AdminDealManagement = lazy(() => import("@/pages/AdminDealManagement"));
const AdminDealsSent = lazy(() => import("@/pages/AdminDealsSent"));
const AdminSuccessStories = lazy(() => import("@/pages/AdminSuccessStories"));
const AdminBrandLogos = lazy(() => import("@/pages/AdminBrandLogos"));
const AdminDeals = lazy(() => import("@/pages/AdminDeals"));
const CreatorSignup = lazy(() => import("@/pages/CreatorSignup"));
const CreatorLogin = lazy(() => import("@/pages/CreatorLogin"));
const HomeCreator = lazy(() => import("@/pages/HomeCreator"));
const ExploreBrands = lazy(() => import("@/pages/ExploreBrands"));
const CreatorEarningsHistory = lazy(() => import("@/pages/CreatorEarningsHistory"));
const CreatorProfile = lazy(() => import("@/pages/CreatorProfile"));
const CreatorNotifications = lazy(() => import("@/pages/CreatorNotifications"));
const CreatorRequests = lazy(() => import("@/pages/CreatorRequests"));
const CreatorDeals = lazy(() => import("@/pages/CreatorDeals"));
const BrandDeals = lazy(() => import("@/pages/BrandDeals"));
const BrandShopify = lazy(() => import("@/pages/BrandShopify"));
const BrandWoo = lazy(() => import("@/pages/BrandWoo"));
const BrandAmazon = lazy(() => import("@/pages/BrandAmazon"));
const BrandTrack = lazy(() => import("@/pages/BrandTrack"));
const BrandNotifications = lazy(() => import("@/pages/BrandNotifications"));
const BrandUnlockedProfiles = lazy(() => import("@/pages/BrandUnlockedProfiles"));
const BrandPaymentReturn = lazy(() => import("@/pages/BrandPaymentReturn"));
const BrandLandingPage = lazy(() => import("@/pages/BrandLandingPage"));
const AdminBrandLandingEditor = lazy(() => import("@/pages/AdminBrandLandingEditor"));
const CreatorLandingPage = lazy(() => import("@/pages/CreatorLandingPage"));
const AdminCreatorLandingEditor = lazy(() => import("@/pages/AdminCreatorLandingEditor"));
const AdminLandingVideos = lazy(() => import("@/pages/AdminLandingVideos"));
const WhiteGloveService = lazy(() => import("@/pages/WhiteGloveService"));
const AdvertiseBrand = lazy(() => import("@/pages/AdvertiseBrand"));
const AdvertiseBrandThankYou = lazy(() => import("@/pages/AdvertiseBrandThankYou"));
const WhiteGloveThankYou = lazy(() => import("@/pages/WhiteGloveThankYou"));
const AdminWhiteGlove = lazy(() => import("@/pages/AdminWhiteGlove"));
const AdminAdvertisements = lazy(() => import("@/pages/AdminAdvertisements"));
const ManageAdmins = lazy(() => import("@/pages/ManageAdmins"));
const AdminChatbot = lazy(() => import("@/pages/AdminChatbot"));
const ChatbotMount = lazy(() => import("@/components/ChatbotWidget"));
const NotFound = lazy(() => import("@/pages/not-found"));

// Section guard: redirects a logged-in admin to the dashboard if they lack the
// section (or aren't super for a super-only route). `section` undefined = any
// logged-in admin (e.g. the dashboard itself); "super" = super admin only.
function AdminSectionGuard({ section, children }: { section?: string; children: React.ReactNode }) {
  const { isSuperAdmin, allowedSections } = useAdminAuth();
  const [, navigate] = useLocation();
  const allowed = !section
    ? true
    : section === "super"
      ? isSuperAdmin
      : isSuperAdmin || allowedSections.includes(section);
  useEffect(() => {
    if (!allowed) navigate("/admin-collabryangad");
  }, [allowed, navigate]);
  if (!allowed) return null;
  return <>{children}</>;
}

function AR({ path, component: Comp, section }: { path: string; component: React.ComponentType<any>; section?: string }) {
  return (
    <Route path={path}>
      {(params: any) => (
        <AdminProtectedRoute>
          <AdminSectionGuard section={section}>
            <Comp {...params} />
          </AdminSectionGuard>
        </AdminProtectedRoute>
      )}
    </Route>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={LandingPage} />
      <Route path="/signup-brand" component={BrandSignup} />
      <Route path="/login-brand" component={BrandLogin} />
      <Route path="/forgot-password-brand" component={ForgotPasswordBrand} />
      <Route path="/forgot-password-creator" component={ForgotPasswordCreator} />
      <Route path="/reset-password" component={ResetPassword} />
      <Route path="/home-brand" component={BrandHome} />
      <Route path="/home-brand/profile" component={BrandProfile} />
      <Route path="/home-brand/search" component={BrandSearch} />
      <Route path="/home-brand/search/creator/:id" component={BrandCreatorProfile} />
      <Route path="/home-brand/matchmaking" component={BrandMatchmaking} />
      <Route path="/home-brand/matchmaking/results" component={BrandMatchmakingResults} />
      <Route path="/home-brand/matchmaking/creator/:id" component={BrandCreatorProfile} />
      <Route path="/home-brand/unlocked" component={BrandUnlockedProfiles} />
      <Route path="/home-brand/unlocked/creator/:id" component={BrandCreatorProfile} />
      {/* Canonical shareable creator URL (brand-only; logged-out → login redirect in-component) */}
      <Route path="/creator/:username" component={BrandCreatorProfile} />
      <Route path="/home-brand/credits" component={BrandCredits} />
      <Route path="/home-brand/shopify" component={BrandShopify} />
      <Route path="/home-brand/woocommerce" component={BrandWoo} />
      <Route path="/home-brand/amazon" component={BrandAmazon} />
      <Route path="/home-brand/links" component={BrandAmazon} />
      <Route path="/home-brand/track" component={BrandTrack} />

      {/* Admin — login is public */}
      <Route path="/admin-collabryangad/login" component={AdminLogin} />

      {/* Admin — all other routes require session; `section` scopes access. */}
      <AR path="/admin-collabryangad" component={AdminDashboard} />
      <AR path="/admin-collabryangad/landing" component={AdminLandingEditor} section="landing" />
      <AR path="/admin-collabryangad/brand-onboarding" component={AdminBrandOnboarding} section="brand-onboarding" />
      <AR path="/admin-collabryangad/credits" component={AdminCreditsManagement} section="credits" />
      <AR path="/admin-collabryangad/categories" component={AdminCategories} section="categories" />
      <AR path="/admin-collabryangad/legal" component={AdminLegalPages} section="legal" />
      <AR path="/admin-collabryangad/creator-onboarding" component={AdminCreatorOnboarding} section="creator-onboarding" />
      <AR path="/admin-collabryangad/creator-invites" component={AdminCreatorInvites} section="creator-invites" />
      <AR path="/admin-collabryangad/pricing" component={AdminPricing} section="pricing" />
      <AR path="/admin-collabryangad/matchmaking" component={AdminMatchmaking} section="matchmaking" />
      <AR path="/admin-collabryangad/campaign-management" component={AdminCampaignManagement as any} section="campaign-management" />
      <AR path="/admin-collabryangad/deal-management" component={AdminDealManagement as any} section="deal-management" />
      <AR path="/admin-collabryangad/deals" component={AdminDeals} section="deal-management" />
      <AR path="/admin-collabryangad/deals-sent" component={AdminDealsSent as any} section="deals-sent" />
      <AR path="/admin-collabryangad/success-stories" component={AdminSuccessStories as any} section="success-story" />
      <AR path="/admin-collabryangad/brand-logos" component={AdminBrandLogos as any} section="logo-ticker" />
      <AR path="/admin-collabryangad/campaigns" component={AdminCampaignsPage as any} section="campaign-management" />
      <AR path="/admin-collabryangad/barter" component={AdminBarterPage as any} section="campaign-management" />
      <AR path="/admin-collabryangad/platform-settings" component={AdminPlatformSettings} section="super" />
      <AR path="/admin-collabryangad/onboarding-tour" component={AdminOnboardingTour} section="onboarding-tour" />
      <AR path="/admin-collabryangad/leads" component={AdminLeads} section="leads" />
      <AR path="/admin-collabryangad/deal-settings" component={AdminDealSettings as any} section="deal-management" />
      <AR path="/admin-collabryangad/campaign-settings" component={AdminCampaignSettings as any} section="campaign-management" />
      <AR path="/admin-collabryangad/brand-landing" component={AdminBrandLandingEditor} section="brand-landing" />
      <AR path="/admin-collabryangad/creator-landing" component={AdminCreatorLandingEditor} section="creator-landing" />
      <AR path="/admin-collabryangad/landing-videos" component={AdminLandingVideos} section="landing-videos" />
      <AR path="/admin-collabryangad/about-us" component={AdminAboutUs} section="about-us" />
      <AR path="/admin-collabryangad/contact-us" component={AdminAboutUs} section="about-us" />
      <AR path="/admin-collabryangad/white-glove" component={AdminWhiteGlove} section="white-glove" />
      <AR path="/admin-collabryangad/advertisement" component={AdminAdvertisements} section="advertisement" />
      <AR path="/admin-collabryangad/manage-admins" component={ManageAdmins} section="manage-admins" />
      <AR path="/admin-collabryangad/chatbot" component={AdminChatbot} section="chatbot" />

      <Route path="/brand" component={BrandLandingPage} />
      <Route path="/creator" component={CreatorLandingPage} />
      {/* Public Success Stories showcase — standalone, no auth. */}
      <Route path="/success-story" component={SuccessStory} />
      <Route path="/home-brand/notifications" component={BrandNotifications} />
      <Route path="/home-brand/deals" component={BrandDeals as any} />
      <Route path="/home-brand/deals/request/:id" component={BrandDeals as any} />
      <Route path="/home-brand/campaigns" component={BrandCampaigns as any} />
      <Route path="/home-brand/campaigns/create" component={BrandCreateCampaign} />
      <Route path="/home-brand/campaigns/create-barter" component={BrandCreateBarter as any} />
      <Route path="/home-brand/campaigns/:id" component={BrandCampaignDetail as any} />
      <Route path="/home-brand/barter/:id" component={BrandBarterDetail} />
      <Route path="/payment-return" component={BrandPaymentReturn} />
      <Route path="/signup-creator" component={CreatorSignup} />
      <Route path="/login-creator" component={CreatorLogin} />
      <Route path="/home-creator" component={HomeCreator} />
      <Route path="/explore-brands" component={ExploreBrands} />
      <Route path="/home-creator/earnings" component={CreatorEarningsHistory} />
      <Route path="/home-creator/profile" component={CreatorProfile} />
      <Route path="/home-creator/notifications" component={CreatorNotifications} />
      <Route path="/home-creator/requests" component={CreatorRequests} />
      <Route path="/home-creator/deals" component={CreatorDeals} />
      <Route path="/home-creator/campaigns" component={CreatorCampaigns} />
      <Route path="/home-creator/campaigns/:id" component={CreatorCampaignDetail} />
      <Route path="/home-creator/barter/:id" component={CreatorCampaignDetail} />
      <Route path="/home-creator/barter">{() => { window.location.replace((import.meta.env.BASE_URL ?? "").replace(/\/$/, "") + "/home-creator/campaigns?tab=barter"); return null; }}</Route>
      <Route path="/terms-conditions" component={TermsAndConditions} />
      <Route path="/privacy-policies" component={PrivacyPolicy} />
      <Route path="/about-us" component={AboutUsPage} />
      <Route path="/contact-us" component={AboutUsPage} />
      <Route path="/white-glove-service" component={WhiteGloveService} />
      <Route path="/white-glove-service/thank-you" component={WhiteGloveThankYou} />
      <Route path="/advertise-your-brand" component={AdvertiseBrand} />
      <Route path="/advertise-your-brand/thank-you" component={AdvertiseBrandThankYou} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AdminAuthProvider>
          <BrandAuthProvider>
            <CreatorAuthProvider>
              <BrandFcmAutoRegister />
              <CreatorFcmAutoRegister />
              <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
                <ScrollToTop />
                <PixelPageViews />
                <DataLayerPageViews />
                <TopProgressBar />
                <Suspense fallback={<PageLoader />}>
                  <Router />
                </Suspense>
                {/* Scripted chatbot — brand bot on brand pages, creator bot on creator pages. */}
                <Suspense fallback={null}>
                  <ChatbotMount />
                </Suspense>
              </WouterRouter>
            </CreatorAuthProvider>
          </BrandAuthProvider>
        </AdminAuthProvider>
        <Toaster />
        <InstallPrompt />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
