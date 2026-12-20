export function reject(domainStatus) {
  throw Object.assign(new Error(domainStatus), {
    domainStatus,
    code: domainStatus,
  });
}
