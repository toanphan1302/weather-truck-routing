class ServiceError(Exception):
    """An outside service did not give a usable answer."""


class NoRouteError(Exception):
    """The service works, but a truck cannot drive between the two places."""
