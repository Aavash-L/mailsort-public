-- =====================================================================
-- Mailsort :: 0008 enterprise plan
--
-- Enterprise is not a self-serve checkout: it is priced per agreement and
-- carries SSO, SCIM, an audit export and an SLA. It still needs to be a real
-- plan value so quota, limits and the settings page treat it like any other.
-- =====================================================================

alter type billing_plan add value if not exists 'enterprise';
