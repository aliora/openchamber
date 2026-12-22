import Foundation

/// The cookies a browser would send to `url` (RFC 6265 §5.4): domain, path, secure and expiry rules.
/// WebKit stores a host-only cookie with a bare domain and a Domain-attribute cookie with a leading dot.
func vegaCookies(_ cookies: [HTTPCookie], for url: URL, now: Date = Date()) -> [HTTPCookie] {
    guard let host = url.host?.lowercased() else { return [] }
    let secure = url.scheme?.lowercased() == "https"
    let requestPath = url.path.isEmpty ? "/" : url.path
    return cookies.filter { cookie in
        if cookie.isSecure && !secure { return false }
        if let expires = cookie.expiresDate, expires < now { return false }
        return domainMatches(host: host, cookieDomain: cookie.domain.lowercased())
            && pathMatches(requestPath: requestPath, cookiePath: cookie.path.isEmpty ? "/" : cookie.path)
    }
}

private func domainMatches(host: String, cookieDomain: String) -> Bool {
    guard cookieDomain.hasPrefix(".") else { return host == cookieDomain }
    let domain = String(cookieDomain.dropFirst())
    return host == domain || host.hasSuffix("." + domain)
}

private func pathMatches(requestPath: String, cookiePath: String) -> Bool {
    guard requestPath.hasPrefix(cookiePath) else { return false }
    return requestPath == cookiePath
        || cookiePath.hasSuffix("/")
        || requestPath.dropFirst(cookiePath.count).hasPrefix("/")
}
