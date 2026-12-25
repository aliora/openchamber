import Contacts

/// What a change replaced or added, so that much and no more is taken back.
struct ContactRecord: Codable, Equatable {
    let id: String
    var givenName: String?
    var familyName: String?
    var addedNumber: String?
    var addedEmail: String?
}

@MainActor
enum ContactWork {
    static let handlers: [String: PhoneHandler] = ["contacts.find": find, "contacts.add": add, "contacts.update": update]

    /// Vega gets the few people that were asked for, never the address book.
    private static let mostFound = 5

    nonisolated private static var keys: [CNKeyDescriptor] {
        [CNContactFormatter.descriptorForRequiredKeys(for: .fullName), CNContactOrganizationNameKey as CNKeyDescriptor,
         CNContactPhoneNumbersKey as CNKeyDescriptor, CNContactEmailAddressesKey as CNKeyDescriptor]
    }

    private static func allow() async throws {
        if CNContactStore.authorizationStatus(for: .contacts) == .notDetermined {
            try PhoneAccess.requireFront()
            _ = try? await CNContactStore().requestAccess(for: .contacts)
        }
        guard [.authorized, .limited].contains(CNContactStore.authorizationStatus(for: .contacts)) else { throw PhoneAccess.denied("Kişiler") }
    }

    /// The store may take long, so it is never asked on the main thread.
    nonisolated private static func offMain<Value: Sendable>(_ work: @escaping @Sendable (CNContactStore) throws -> Value) async throws -> Value {
        try await Task.detached { try work(CNContactStore()) }.value
    }

    nonisolated private static func contact(_ id: String?, in store: CNContactStore) throws -> CNContact {
        guard let id, let contact = try? store.unifiedContact(withIdentifier: id, keysToFetch: keys) else { throw PhoneFailure.gone }
        return contact
    }

    nonisolated private static func name(_ contact: CNContact) -> String {
        CNContactFormatter.string(from: contact, style: .fullName) ?? contact.organizationName
    }

    private static func find(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        let query = call.parameters.query ?? ""
        let isLimited = CNContactStore.authorizationStatus(for: .contacts) == .limited
        return .read {
            let (rows, count) = try await offMain { store in
                let isNumber = query.contains(/^[+\d\s()-]{5,}$/)
                let predicate = isNumber ? CNContact.predicateForContacts(matching: CNPhoneNumber(stringValue: query)) : CNContact.predicateForContacts(matchingName: query)
                let found = try store.unifiedContacts(matching: predicate, keysToFetch: keys)
                return (found.prefix(mostFound).map(Row.init), found.count)
            }
            var data: [String: Any] = ["people": rows.map(\.json), "more": max(0, count - rows.count)]
            if isLimited { data["note"] = "The user lets Vega see only some contacts." }
            return data
        }
    }

    private struct Row: Sendable {
        let id: String, name: String, numbers: [[String: String]], emails: [String]

        nonisolated init(_ contact: CNContact) {
            id = contact.identifier
            name = ContactWork.name(contact)
            numbers = contact.phoneNumbers.map { ["number": $0.value.stringValue, "label": $0.label.map { CNLabeledValue<CNPhoneNumber>.localizedString(forLabel: $0) } ?? ""] }
            emails = contact.emailAddresses.map { $0.value as String }
        }

        var json: [String: Any] { ["id": id, "name": name, "numbers": numbers, "emails": emails] }
    }

    /// The last word is the family name.
    nonisolated static func split(_ name: String) -> (given: String, family: String) {
        let words = name.split(separator: " ").map(String.init)
        return words.count < 2 ? (name, "") : (words.dropLast().joined(separator: " "), words.last ?? "")
    }

    private static func text(_ title: String, name: String, _ parameters: PhoneParameters) -> PhoneText {
        PhoneText(title, [name, parameters.number, parameters.email].compactMap { $0 }.joined(separator: " · "),
                  fields: [("Kişi", name), ("Numara", parameters.number), ("E-posta", parameters.email)])
    }

    private static func add(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        let parameters = call.parameters
        let name = parameters.name ?? ""
        return PhonePlan(ask: text("Kişi ekle", name: name, parameters)) {
            let id = try await offMain { store in
                let contact = CNMutableContact()
                (contact.givenName, contact.familyName) = split(name)
                extend(contact, parameters)
                let request = CNSaveRequest()
                request.add(contact, toContainerWithIdentifier: nil)
                try store.execute(request)
                return contact.identifier
            }
            return .init(card: text("Kişi eklendi", name: name, parameters), undo: .removeContact(id: id), data: ["id": id])
        }
    }

    nonisolated private static func extend(_ contact: CNMutableContact, _ parameters: PhoneParameters) {
        if let number = parameters.number { contact.phoneNumbers.append(CNLabeledValue(label: CNLabelPhoneNumberMobile, value: CNPhoneNumber(stringValue: number))) }
        if let email = parameters.email { contact.emailAddresses.append(CNLabeledValue(label: CNLabelHome, value: email as NSString)) }
    }

    private static func update(_ call: PhoneCall) async throws -> PhonePlan {
        try await allow()
        let parameters = call.parameters
        let before = try await offMain { store in
            let contact = try contact(parameters.id, in: store)
            return (name: name(contact), given: contact.givenName, family: contact.familyName)
        }
        let fields: [(String, String?)] = [("Kişi", before.name), ("Yeni ad", parameters.name), ("Eklenecek numara", parameters.number), ("Eklenecek e-posta", parameters.email)]
        return PhonePlan(ask: PhoneText("Kişiyi değiştir", before.name, fields: fields)) {
            let id = try await offMain { store in
                guard let contact = try contact(parameters.id, in: store).mutableCopy() as? CNMutableContact else { throw PhoneFailure.gone }
                if let name = parameters.name { (contact.givenName, contact.familyName) = split(name) }
                extend(contact, parameters)
                let request = CNSaveRequest()
                request.update(contact)
                try store.execute(request)
                return contact.identifier
            }
            let record = ContactRecord(id: id, givenName: parameters.name.map { _ in before.given }, familyName: parameters.name.map { _ in before.family },
                                       addedNumber: parameters.number, addedEmail: parameters.email)
            return .init(card: text("Kişi değişti", name: parameters.name ?? before.name, parameters), undo: .restoreContact(record), data: ["id": id])
        }
    }

    static func remove(_ id: String) async throws {
        try await allow()
        try await offMain { store in
            guard let contact = try? contact(id, in: store).mutableCopy() as? CNMutableContact else { return }
            let request = CNSaveRequest()
            request.delete(contact)
            try store.execute(request)
        }
    }

    static func restore(_ record: ContactRecord) async throws {
        try await allow()
        try await offMain { store in
            guard let contact = try contact(record.id, in: store).mutableCopy() as? CNMutableContact else { throw PhoneFailure.gone }
            if let given = record.givenName { contact.givenName = given }
            if let family = record.familyName { contact.familyName = family }
            if let index = contact.phoneNumbers.lastIndex(where: { $0.value.stringValue == record.addedNumber }) { contact.phoneNumbers.remove(at: index) }
            if let index = contact.emailAddresses.lastIndex(where: { $0.value as String == record.addedEmail }) { contact.emailAddresses.remove(at: index) }
            let request = CNSaveRequest()
            request.update(contact)
            try store.execute(request)
        }
    }
}
