'use strict';

// These are visibility checks only. Core verifies the selected project and
// the permission for each request, including changes to global settings.
function operationsAccess(can) {
  const settings = can('settings.view') || can('settings.manage');
  const health = settings || can('health.view') || can('health.manage');
  const monitoring = health && can('nodes.view');
  const incidents = can('abuse.view') || can('abuse.manage');
  return {
    health,
    monitoring,
    probes: monitoring,
    telegram: settings,
    abuse: settings || incidents,
    security: incidents || (can('nodes.view') && (can('security.view') || can('security.manage'))),
  };
}

function canReadAvailability(can) {
  return operationsAccess(can).monitoring;
}

function settingsTab(value, telegram) {
  if (!value && (telegram === 'linked' || telegram === 'error')) return 'auth';
  switch (value) {
    case 'providers': return 'probes';
    case 'antiabuse': return 'abuse';
    case 'accounts': return 'auth';
    default: return value;
  }
}

module.exports = { operationsAccess, canReadAvailability, settingsTab };
