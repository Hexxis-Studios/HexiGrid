(() => {
  function isChatGPTPlan(provider) {
    return provider?.apiStyle === 'chatgpt-plan' && provider.baseUrl === 'https://api.openai.com/v1';
  }
  function isChatGPTFreePlan(provider) {
    if (!isChatGPTPlan(provider)) return false;
    const currentPlan = provider.chatGPTReportedPlan;
    if (currentPlan && Number.isFinite(Date.parse(provider.chatGPTPlanReportedAt))) return currentPlan === 'free';
    return provider.chatGPTPlanAtSignIn === 'free';
  }

  globalThis.HexiGridModelCostPolicy = Object.freeze({
    isChatGPTFreePlan, isChatGPTPlan,
    modelAllowed: (policy, model) => policy === 'all-models' || model.free === true ||
      (policy === 'free-and-plans' && model.planAccess === true),
    chatGPTPlanLabels: Object.freeze({ free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' }),
    providerAllowed: (policy, provider) => policy === 'all-models' || Boolean(provider?.local) || isChatGPTFreePlan(provider) ||
      (policy === 'free-and-plans' && isChatGPTPlan(provider)),
  });
})();
