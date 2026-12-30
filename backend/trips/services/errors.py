import logging


class ServiceError(Exception):
    """An outside service did not give a usable answer."""

    log_level = logging.WARNING


class ServiceSetupError(ServiceError):
    """A service refuses us because of our own setup. Only the owner of the app can fix it."""

    log_level = logging.ERROR


class NoRouteError(Exception):
    """The service works, but a truck cannot drive between the two places."""
