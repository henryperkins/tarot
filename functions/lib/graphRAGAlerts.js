// GraphRAG telemetry alert helpers
// Emits human-friendly warnings for missing or degraded GraphRAG grounding.

export function collectGraphRAGAlerts(promptMeta = {}) {
    const graphMeta = promptMeta?.graphRAG;
    const alerts = [];

    if (!graphMeta) return alerts;

    const reasonAlerts = {
        reference_integrity_failed: 'GraphRAG: references removed after an integrity check failed',
        no_patterns_detected: 'GraphRAG: no patterns detected',
        projection_rejected: 'GraphRAG: deck projection rejected reference candidates',
        unverified_reference_provenance: 'GraphRAG: unverified reference provenance',
        // Exceptions report retrieval_error; this code now means nothing was available.
        retrieval_failed_or_empty: 'GraphRAG: no reference passages available',
        retrieval_error: 'GraphRAG: retrieval error',
        removed_for_budget: 'GraphRAG: references removed for budget'
    };
    if (Object.hasOwn(reasonAlerts, graphMeta.skippedReason)) alerts.push(reasonAlerts[graphMeta.skippedReason]);

    // Only warn when GraphRAG had something to contribute but was omitted.
    // If no passages were retrieved (e.g. no graph keys/patterns), omission is expected.
    const passagesProvided =
        (typeof graphMeta.passagesProvided === 'number' ? graphMeta.passagesProvided : null) ??
        (typeof graphMeta.passagesRetrieved === 'number' ? graphMeta.passagesRetrieved : 0);
    const visibleInOutput = graphMeta.debugVisibleInOutput === true || graphMeta.visibleInOutput === true;

    if (graphMeta.includedInPrompt === false && passagesProvided > (graphMeta.inapplicablePassageCount || 0) && !visibleInOutput) {
        alerts.push('GraphRAG passages were retrieved but omitted from prompt');
    }

    const passagesUsed = graphMeta.passagesUsedInPrompt;
    const truncated = graphMeta.truncatedPassages;
    if (typeof truncated === 'number' && typeof passagesUsed === 'number' && truncated > passagesUsed) {
        alerts.push(`GraphRAG passages heavily truncated (${truncated} trimmed vs ${passagesUsed} kept)`);
    }

    const semanticRequested = graphMeta.semanticScoringRequested === true;
    if (semanticRequested && graphMeta.semanticScoringFallback) {
        const reason = graphMeta.semanticScoringFallbackReason;
        if (reason === 'embeddings-not-configured') {
            alerts.push('GraphRAG semantic scoring unavailable: embeddings are not configured');
        } else if (graphMeta.semanticScoringAttempted === true) {
            alerts.push(`GraphRAG semantic scoring fell back to keyword ranking${reason ? ` (${reason})` : ''}`);
        }
    }

    return alerts;
}

/**
 * Apply GraphRAG alerts to narrative payload and log warnings.
 *
 * Collects alerts from promptMeta, logs them, and merges into contextDiagnostics.
 * Returns the alerts for potential further processing.
 *
 * @param {Object} narrativePayload - Payload with promptMeta and contextDiagnostics
 * @param {string} requestId - Request ID for log correlation
 * @param {string} providerId - Backend provider ID for logging
 * @returns {string[]} Array of alert messages
 */
export function applyGraphRAGAlerts(narrativePayload, requestId, providerId) {
    const alerts = collectGraphRAGAlerts(narrativePayload?.promptMeta || {});

    if (alerts.length > 0) {
        alerts.forEach(msg => console.warn(`[${requestId}] [${providerId}] ${msg}`));
        narrativePayload.contextDiagnostics = Array.from(new Set([
            ...(narrativePayload.contextDiagnostics || []),
            ...alerts
        ]));
    }

    return alerts;
}
